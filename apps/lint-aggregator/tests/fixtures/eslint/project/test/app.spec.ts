import { sum } from "../src/app";

describe("sum", () => {
  it("adds", () => {
    const input: any = 2;
    expect(sum(input, 1, 1, 1, 1, 1)).toBe(5);
  });
});
