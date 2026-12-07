import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { COMPUTER_HANDOFF_KINDS } from './computer-relay-types'
import {
  OptionalFiniteNumber,
  OptionalString,
  requiredString
} from '../rpc-contract/rpc-param-primitives'

export const ComputerHandoff = lazyZodSchema(() =>
  z.object({
    app: requiredString('Missing required --app'),
    reason: requiredString('Missing required --reason'),
    kind: z.enum(COMPUTER_HANDOFF_KINDS).optional(),
    worktree: OptionalString,
    timeoutMs: OptionalFiniteNumber
  })
)

export const ComputerRelayControlParams = lazyZodSchema(() =>
  z.object({
    targetId: requiredString('Missing required targetId'),
    action: z.enum(['get', 'pause', 'resume'])
  })
)

const FrameRef = lazyZodSchema(() =>
  z.object({
    epoch: z.number().int(),
    crop: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    mainOrigin: z.object({ x: z.number(), y: z.number() })
  })
)

export const ComputerWindowcastParams = lazyZodSchema(() =>
  z.object({
    targetId: requiredString('Missing required targetId'),
    maxEdge: z.number().int().min(320).max(2048).optional(),
    // Why opt-in: a phone that cannot draw the element list keeps getting `{ kind: 'locked' }`.
    lockedElements: z.boolean().optional()
  })
)

// Text is never logged; only the person's phone sends it, and only while they hold the app.
export const ComputerRelayInputParams = lazyZodSchema(() =>
  z.object({
    targetId: requiredString('Missing required targetId'),
    input: z.discriminatedUnion('type', [
      z.object({
        type: z.literal('tap'),
        fx: z.number().min(0).max(1),
        fy: z.number().min(0).max(1),
        frame: FrameRef,
        mouseButton: z.enum(['left', 'right']).optional()
      }),
      z.object({
        type: z.literal('scroll'),
        fx: z.number().min(0).max(1),
        fy: z.number().min(0).max(1),
        frame: FrameRef,
        direction: z.enum(['up', 'down'])
      }),
      z.object({ type: z.literal('text'), text: z.string().max(2000) }),
      z.object({
        type: z.literal('key'),
        key: z.enum(['Return', 'Tab', 'Escape', 'Delete', 'Left', 'Right'])
      }),
      // Element list shown while the Mac is locked: accessibility actions only, never synthetic input.
      z.object({
        type: z.literal('element'),
        token: z.string().min(1).max(200),
        ref: z.string().min(1).max(40),
        action: z.enum(['press', 'setValue']),
        value: z.string().max(2000).optional()
      })
    ])
  })
)
