const tags = ["memory-context", "session-mode"];
const opening = tags.map((tag) => `<${tag}>`);
const closing = tags.map((tag) => `</${tag}>`);

export class StreamingContextScrubber {
  #pending = "";
  #blocks: number[] = [];

  push(delta: string) {
    let input = this.#pending + delta;
    this.#pending = "";
    let visible = "";
    while (input.length) {
      const mark = input.indexOf("<");
      if (mark < 0) return this.#blocks.length ? visible : visible + input;
      if (!this.#blocks.length) visible += input.slice(0, mark);
      input = input.slice(mark);
      const lower = input.toLowerCase();
      const openIndex = opening.findIndex((tag) => lower.startsWith(tag));
      const closeIndex = closing.findIndex((tag) => lower.startsWith(tag));
      if (openIndex !== -1) {
        this.#blocks.push(openIndex);
        input = input.slice(opening[openIndex]!.length);
      } else if (closeIndex !== -1) {
        if (this.#blocks.at(-1) === closeIndex) this.#blocks.pop();
        input = input.slice(closing[closeIndex]!.length);
      } else if (opening.some((tag) => tag.startsWith(lower)) || closing.some((tag) => tag.startsWith(lower))) {
        this.#pending = input;
        return visible;
      } else {
        if (!this.#blocks.length) visible += "<";
        input = input.slice(1);
      }
    }
    return visible;
  }

  finish() {
    const end = !this.#blocks.length && this.#pending === "<" ? "<" : "";
    this.#pending = "";
    this.#blocks = [];
    return end;
  }
}
