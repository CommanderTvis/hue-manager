/** Token bucket refilling `maxTokens` per `periodMs`, on a monotonic clock. */
export class RateLimiter {
  private tokens: number;
  private lastRefill = performance.now();

  constructor(private readonly maxTokens: number, private readonly periodMs = 1000) {
    this.tokens = maxTokens;
  }

  async acquire(): Promise<void> {
    for (;;) {
      const now = performance.now();
      this.tokens = Math.min(this.maxTokens, this.tokens + ((now - this.lastRefill) / this.periodMs) * this.maxTokens);
      this.lastRefill = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await Bun.sleep(Math.ceil(((1 - this.tokens) / this.maxTokens) * this.periodMs));
    }
  }
}
