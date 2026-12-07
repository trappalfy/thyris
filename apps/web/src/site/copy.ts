const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

/** 9n -> "nine"; larger numbers stay digits. Copy that depends on protocol params uses this. */
export const timesWord = (n: bigint | number) => WORDS[Number(n)] ?? String(n);

/** "about half a minute" style wording for a slot count. */
export function slotsAsTime(slots: bigint | number, slotSeconds: number): string {
  const s = Number(slots) * slotSeconds;
  if (s < 45 && s >= 20) return "about half a minute";
  if (s < 20) return `about ${Math.round(s)} seconds`;
  const m = Math.round(s / 60);
  return m === 1 ? "about a minute" : `about ${m} minutes`;
}
