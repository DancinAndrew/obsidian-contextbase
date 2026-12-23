// Asking a person, not a program: only an interactive terminal counts, and there is no --yes.
// This stops an agent from confirming by accident or by habit. It is not a security boundary.
import { createInterface } from "node:readline/promises";

// Text from a note or an agent must not be able to repaint the screen it is shown on.
export function printable(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, "\ufffd");
}

export async function confirmed(code: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error("\nNothing was changed. A person has to confirm this in an interactive terminal.");
    return false;
  }
  // Node prints its warnings a moment late, and Node 22 has one about SQLite. Not behind the question.
  await new Promise(resolve => setImmediate(resolve));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await prompt.question(`\nType ${code} to confirm: `)).trim() === code) return true;
  } finally {
    prompt.close();
  }
  console.log("Nothing was changed.");
  return false;
}
