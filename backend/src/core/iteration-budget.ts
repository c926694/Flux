export class IterationBudget {
  #used = 0;

  constructor(readonly limit: number) {}

  get used() {
    return this.#used;
  }

  get remaining() {
    return this.limit - this.#used;
  }

  consume() {
    if (this.remaining === 0) return false;
    this.#used += 1;
    return true;
  }

  refund() {
    if (this.#used > 0) this.#used -= 1;
  }
}
