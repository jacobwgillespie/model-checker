import {done, process, processEntityModel, run, when} from '../src'

// =============================================================================
// OCI Registry Garbage Collection Race Condition
// =============================================================================
//
// This demo shows how process-based model checking can detect race conditions
// in a garbage collection scenario.
//
// Key insight: Every shared state read is a yield point, so even guards that
// check multiple fields can have races between the checks!

type BlobDBState = 'exists' | 'marked' | 'deleted'
type BlobS3State = 'exists' | 'deleted'

interface RegistryState {
  blobDB: BlobDBState
  blobS3: BlobS3State
  manifest: boolean
  blobLink: boolean
}

console.log('='.repeat(70))
console.log('OCI Registry GC Race Condition - Model Checking')
console.log('='.repeat(70))
console.log()

// =============================================================================
// Model 1: Naive GC (obvious race condition)
// =============================================================================
// GC doesn't check for links before deleting, pusher creates a dangling link.

const naiveGC = process<RegistryState>()({
  actions: {
    gc: (s) => {
      when(s.blobDB === 'exists')
      s.blobDB = 'marked'

      // NAIVE: doesn't check for links!
      when(s.blobS3 === 'exists')
      s.blobS3 = 'deleted'

      when(s.blobDB === 'marked')
      s.blobDB = 'deleted'
      done()
    },
  },
})

const naivePusher = process<RegistryState>()({
  actions: {
    push: (s) => {
      when(!s.manifest)
      s.manifest = true

      // Links even if S3 is deleted!
      when(s.blobDB !== 'deleted')
      s.blobLink = true
      done()
    },
  },
})

const initialState: RegistryState = {
  blobDB: 'exists',
  blobS3: 'exists',
  manifest: false,
  blobLink: false,
}

run(
  'Model 1: NAIVE GC (no link check)',
  processEntityModel({
    init: initialState,
    processes: {gc: naiveGC, pusher: naivePusher},
    invariants: [
      {name: 'no dangling links', check: (ctx) => (ctx.state.blobLink ? ctx.state.blobS3 === 'exists' : true)},
    ],
  }),
  {maxStates: 20000},
)

// =============================================================================
// Model 2: "Safe" GC (still has TOCTOU race!)
// =============================================================================
// Even with guards, multi-field checks aren't atomic because each read yields.
// The race: pusher checks S3 exists, GC deletes S3, pusher creates link.

const safeGC = process<RegistryState>()({
  actions: {
    gc: (s) => {
      when(s.blobDB === 'exists')
      s.blobDB = 'marked'

      // Check for links before deleting
      when(!s.blobLink && s.blobS3 === 'exists')
      s.blobS3 = 'deleted'

      when(s.blobDB === 'marked')
      s.blobDB = 'deleted'
      done()
    },
  },
})

const safePusher = process<RegistryState>()({
  actions: {
    push: (s) => {
      when(!s.manifest)
      s.manifest = true

      // Check S3 exists before linking - but this isn't atomic!
      when(s.blobDB === 'exists' && s.blobS3 === 'exists')
      s.blobLink = true
      done()
    },
  },
})

run(
  'Model 2: "SAFE" GC (TOCTOU race - guard reads are yield points!)',
  processEntityModel({
    init: initialState,
    processes: {gc: safeGC, pusher: safePusher},
    invariants: [
      {name: 'no dangling links', check: (ctx) => (ctx.state.blobLink ? ctx.state.blobS3 === 'exists' : true)},
    ],
  }),
  {maxStates: 20000},
)

console.log('='.repeat(70))
console.log('Summary:')
console.log('  Model 1: Race found - naive GC deletes S3 while pusher creates link')
console.log('  Model 2: Race found - even guards have TOCTOU (each read yields!)')
console.log('')
console.log('Key insight: Every shared state read is a yield point.')
console.log('             Guards checking multiple fields are NOT atomic.')
console.log('             Real fix requires transactions or locks.')
console.log('='.repeat(70))
