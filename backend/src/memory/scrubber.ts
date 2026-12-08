const open = "<memory-context>";
const close = "</memory-context>";

export class StreamingContextScrubber {
  #pending = "";
  #depth = 0;

  push(delta: string) {
    let input = this.#pending + delta;
    this.#pending = "";
    let visible = "";
    while (input.length) {
      const mark = input.indexOf("<");
      if (mark < 0) return this.#depth ? visible : visible + input;
      if (!this.#depth) visible += input.slice(0, mark);
      input = input.slice(mark);
      const lower = input.toLowerCase();
      if (lower.startsWith(open)) {
        this.#depth += 1;
        input = input.slice(open.length);
      } else if (this.#depth && lower.startsWith(close)) {
        this.#depth -= 1;
        input = input.slice(close.length);
      } else if (open.startsWith(lower) || (this.#depth && close.startsWith(lower))) {
        this.#pending = input;
        return visible;
      } else {
        if (!this.#depth) visible += "<";
        input = input.slice(1);
      }
    }
    return visible;
  }

  finish() {
    const end = !this.#depth && this.#pending === "<" ? "<" : "";
    this.#pending = "";
    this.#depth = 0;
    return end;
  }
}
