package expo.modules.orcaphonecontrol

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject

class PhoneHttpResponse(val status: Int, val body: JSONObject)

fun phoneError(status: Int, code: String, message: String = code): PhoneHttpResponse =
  PhoneHttpResponse(status, JSONObject().put("result", "error").put("error", code).put("message", message))

class PhoneControlServer(
  private val token: () -> String?,
  private val handle: (String, JSONObject) -> PhoneHttpResponse
) {
  companion object {
    const val PORT = 18766
    private const val MAX_HEAD = 8192
    private const val MAX_BODY = 65536
  }

  private var socket: ServerSocket? = null
  private var workers: ExecutorService? = null

  val listening: Boolean
    get() = socket?.isClosed == false

  fun start() {
    val server = ServerSocket()
    server.reuseAddress = true
    server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), PORT), 8)
    socket = server
    workers = Executors.newFixedThreadPool(3)
    Thread({ acceptLoop(server) }, "orca-phone-control").apply {
      isDaemon = true
      start()
    }
  }

  fun stop() {
    runCatching { socket?.close() }
    socket = null
    workers?.shutdownNow()
    workers = null
  }

  private fun acceptLoop(server: ServerSocket) {
    while (!server.isClosed) {
      val client = try {
        server.accept()
      } catch (_: Exception) {
        return
      }
      val pool = workers
      if (pool == null) {
        runCatching { client.close() }
        return
      }
      try {
        pool.execute { serve(client) }
      } catch (_: Exception) {
        runCatching { client.close() }
      }
    }
  }

  private fun serve(client: Socket) {
    try {
      client.use {
        it.soTimeout = 5000
        val response = try {
          route(BufferedInputStream(it.getInputStream()))
        } catch (_: Exception) {
          phoneError(400, "bad_request")
        }
        val bytes = response.body.toString().toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 ${response.status} ${reason(response.status)}\r\n" +
          "Content-Type: application/json; charset=utf-8\r\n" +
          "Content-Length: ${bytes.size}\r\n" +
          "Cache-Control: no-store\r\n" +
          "Connection: close\r\n\r\n"
        val output = it.getOutputStream()
        output.write(head.toByteArray(Charsets.US_ASCII))
        output.write(bytes)
        output.flush()
      }
    } catch (_: Exception) {
      // The client left while the owner was deciding; nothing to report to.
    }
  }

  private fun route(input: InputStream): PhoneHttpResponse {
    val head = readHead(input) ?: return phoneError(400, "bad_request")
    val lines = head.split("\r\n")
    val request = lines.first().split(" ")
    if (request.size != 3 || request[0] != "POST") {
      return phoneError(405, "method_not_allowed")
    }
    val pairs = lines.drop(1).filter { it.contains(':') }.map {
      it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim()
    }
    if (pairs.count { it.first == "host" } != 1 || pairs.count { it.first == "authorization" } > 1) {
      return phoneError(403, "forbidden")
    }
    val headers = pairs.toMap()
    // Browsers always attach Origin or Sec-Fetch-* to cross-site requests; a page must never reach this.
    if (headers["host"] != "127.0.0.1:$PORT" || headers.containsKey("origin") ||
      headers.keys.any { it.startsWith("sec-fetch-") }) {
      return phoneError(403, "forbidden")
    }
    val expected = token() ?: return phoneError(403, "forbidden", "token not set")
    val supplied = headers["authorization"]?.takeIf { it.startsWith("Bearer ") }?.removePrefix("Bearer ")
      ?: return phoneError(403, "forbidden")
    if (!MessageDigest.isEqual(expected.toByteArray(Charsets.UTF_8), supplied.toByteArray(Charsets.UTF_8))) {
      return phoneError(403, "forbidden")
    }
    val length = headers["content-length"]?.toIntOrNull() ?: 0
    if (length < 0 || length > MAX_BODY) {
      return phoneError(413, "too_large")
    }
    val body = readExact(input, length) ?: return phoneError(400, "bad_request")
    val json = if (body.isEmpty()) JSONObject() else JSONObject(String(body, Charsets.UTF_8))
    return handle(request[1].removePrefix("/"), json)
  }

  private fun readHead(input: InputStream): String? {
    val buffer = ByteArrayOutputStream()
    var matched = 0
    val terminator = byteArrayOf(13, 10, 13, 10)
    while (buffer.size() < MAX_HEAD) {
      val next = input.read()
      if (next < 0) {
        return null
      }
      buffer.write(next)
      matched = if (next.toByte() == terminator[matched]) matched + 1 else if (next == 13) 1 else 0
      if (matched == 4) {
        return buffer.toString(Charsets.US_ASCII.name()).removeSuffix("\r\n\r\n")
      }
    }
    return null
  }

  private fun readExact(input: InputStream, length: Int): ByteArray? {
    val bytes = ByteArray(length)
    var offset = 0
    while (offset < length) {
      val read = input.read(bytes, offset, length - offset)
      if (read < 0) {
        return null
      }
      offset += read
    }
    return bytes
  }

  private fun reason(status: Int): String = when (status) {
    200 -> "OK"
    400 -> "Bad Request"
    403 -> "Forbidden"
    404 -> "Not Found"
    405 -> "Method Not Allowed"
    409 -> "Conflict"
    413 -> "Payload Too Large"
    503 -> "Service Unavailable"
    else -> "Error"
  }
}
