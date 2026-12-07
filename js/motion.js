/**
 * Momentum ("inertia") for panning.
 *
 * Two friction models, both with a stop point known as soon as the coast
 * starts, which is what the velocity-aware prefetch relies on:
 *
 * - 'constant': constant deceleration `friction` (px/s²), like sliding
 *   friction. Coast distance is v² / (2·friction).
 * - 'exponential': velocity decays as e^(-friction·t) (friction in 1/s), like
 *   drag in a fluid. Coast distance is v / friction.
 *
 * Velocities and distances are in screen pixels so the feel is the same at
 * every zoom level.
 */
export const DEFAULT_MOMENTUM = { model: 'constant', friction: 1500, maxVelocity: 8000 }

const STOP_SPEED = 5 // px/s; below this an exponential coast is over

export class Momentum {
  constructor(opts = {}) {
    this.opts = { ...DEFAULT_MOMENTUM, ...opts }
    this.velocity = 0
  }

  get active() {
    return this.velocity !== 0
  }

  start(velocity) {
    const max = this.opts.maxVelocity
    this.velocity = Math.max(-max, Math.min(max, velocity))
    if (Math.abs(this.velocity) < STOP_SPEED) this.velocity = 0
  }

  stop() {
    this.velocity = 0
  }

  /** Distance (px, signed) the coast will still travel if left alone. */
  remaining() {
    return coastDistance(this.velocity, this.opts)
  }

  /** Advance by `dt` seconds and return the distance moved (px, signed). */
  step(dt) {
    const v = this.velocity
    if (v === 0 || dt <= 0) return 0
    const f = this.opts.friction
    if (this.opts.model === 'exponential') {
      const decay = Math.exp(-f * dt)
      this.velocity = v * decay
      if (Math.abs(this.velocity) < STOP_SPEED) this.velocity = 0
      return (v / f) * (1 - decay)
    }
    const speed = Math.abs(v)
    if (speed <= f * dt) {
      // Comes to rest within this step: travel exactly the rest of the coast.
      this.velocity = 0
      return (v * speed) / (2 * f)
    }
    const sign = Math.sign(v)
    this.velocity = v - sign * f * dt
    return v * dt - (sign * f * dt * dt) / 2
  }
}

/** Signed coast distance (px) for initial velocity `v` (px/s). */
export function coastDistance(v, opts = DEFAULT_MOMENTUM) {
  const { model, friction } = { ...DEFAULT_MOMENTUM, ...opts }
  if (model === 'exponential') return v / friction
  return (v * Math.abs(v)) / (2 * friction)
}

/** Initial velocity (px/s) that coasts exactly `d` px. */
export function velocityForDistance(d, opts = DEFAULT_MOMENTUM) {
  const { model, friction } = { ...DEFAULT_MOMENTUM, ...opts }
  if (model === 'exponential') return d * friction
  return Math.sign(d) * Math.sqrt(2 * friction * Math.abs(d))
}

/**
 * Estimates release velocity from recent pointer positions. Only the last
 * `windowMs` of movement counts, so a drag that stops before release does
 * not fling.
 */
export class VelocityTracker {
  constructor(windowMs = 80) {
    this.windowMs = windowMs
    this.samples = []
  }

  reset() {
    this.samples.length = 0
  }

  add(timeMs, x) {
    this.samples.push({ t: timeMs, x })
    const cutoff = timeMs - this.windowMs * 2
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift()
  }

  /** Velocity in px/s as of `nowMs`. */
  velocity(nowMs) {
    const s = this.samples
    if (s.length < 2) return 0
    const last = s[s.length - 1]
    if (nowMs - last.t > this.windowMs * 0.6) return 0 // pointer had stopped
    let first = last
    for (let i = s.length - 2; i >= 0; i--) {
      if (last.t - s[i].t > this.windowMs) break
      first = s[i]
    }
    const dt = last.t - first.t
    return dt > 0 ? ((last.x - first.x) / dt) * 1000 : 0
  }
}
