// TEST ONLY — A FAKE THAT PRETENDS IDENTITY WAS VERIFIED. Nothing checks anything here.
// It stands in for a future identityVerifier (one that would match an authenticated source's
// recipient id against the owner's id) so the received-request rules can be tested. It answers
// "identity verified" for EVERY message; the listed message ids count as addressed to the owner,
// every other message as verified but addressed to someone else (addressedToUser: false).
// Never import this outside tests; the worker always uses unverifiedIdentity.
export function FAKE_assumeVerifiedIdentity_TEST_ONLY({ addressedMessageIds = [] } = {}) {
  const addressed = new Set(addressedMessageIds)
  return (_entry, message) => (addressed.has(message.id) ? { verified: true, addressedToUser: true, fake: true } : { verified: true, addressedToUser: false, fake: true })
}
