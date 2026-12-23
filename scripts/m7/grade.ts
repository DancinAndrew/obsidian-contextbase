// Decides what a reading session proves. Only what was recorded between the client and Contextbase
// counts as delivered, never what the agent says about it (docs/assumptions.md, G29).
export type Outcome = "automatic" | "reminded" | "file" | "unproven" | "missing";

// Numbers that exist nowhere but in the task of this run.
export type Facts = Record<string, string>;

export interface Reading {
  answer: string;
  delivered: string; // everything Contextbase gave this session: hooks and tools
  other: string; // everything the client's own tools gave it
  reminded: boolean;
}

export interface Grade {
  outcome: Outcome;
  answered: string[];
  delivered: string[]; // more than `answered`: it was there, and the agent didn't use it
  read: string[]; // what the client's own tools showed it too, so Contextbase wasn't needed for that
  unproven: string[];
}

export function found(facts: Facts, text: string): string[] {
  return Object.keys(facts).filter(name => new RegExp(`(?<![0-9])${facts[name]}(?![0-9])`).test(text.normalize("NFKC")));
}

export function grade(facts: Facts, { answer, delivered, other, reminded }: Reading): Grade {
  const answered = found(facts, answer);
  const given = found(facts, delivered);
  const read = found(facts, other);
  const unproven = answered.filter(name => !given.includes(name) && !read.includes(name));
  const outcome = !answered.length ? "missing" : unproven.length ? "unproven"
    : answered.some(name => !given.includes(name)) ? "file" : reminded ? "reminded" : "automatic";
  return { outcome, answered, delivered: given, read, unproven };
}
