import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { debounce } from './debounce.js'

describe('debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs once with the latest arguments after calls pause for the wait', () => {
    const fn = vi.fn()
    const debounced = debounce(fn, 300)
    debounced('a')
    vi.advanceTimersByTime(299)
    debounced('ab')
    vi.advanceTimersByTime(299)
    expect(fn).not.toHaveBeenCalled()
    expect(debounced.pending()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledExactlyOnceWith('ab')
    expect(debounced.pending()).toBe(false)
  })

  it('cancel drops the pending call', () => {
    const fn = vi.fn()
    const debounced = debounce(fn, 300)
    debounced('a')
    debounced.cancel()
    vi.advanceTimersByTime(300)
    expect(fn).not.toHaveBeenCalled()
    expect(debounced.pending()).toBe(false)
  })

  it('flush runs a pending call now, once, and does nothing when none is pending', () => {
    const fn = vi.fn()
    const debounced = debounce(fn, 300)
    debounced.flush()
    expect(fn).not.toHaveBeenCalled()
    debounced('a')
    debounced.flush()
    vi.advanceTimersByTime(300)
    expect(fn).toHaveBeenCalledExactlyOnceWith('a')
  })

  it('keeps each debouncer independent', () => {
    const first = vi.fn()
    const second = vi.fn()
    const a = debounce(first, 300)
    const b = debounce(second, 300)
    a(1)
    b(2)
    a.cancel()
    vi.advanceTimersByTime(300)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledExactlyOnceWith(2)
  })
})
