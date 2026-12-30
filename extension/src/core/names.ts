/**
 * Finds the names in a block of code that a student can change without a change of the meaning.
 * When this is not certain, the name is not in the result, and another name counts as different code.
 */
import { pairs, type Token } from "./tokens";

/** How a name must be written at each place where it appears: "short" is `{ name }`, which becomes `{ name: other }`. */
export interface Name {
  /** The index of the token that declares it. */
  declared: number;
  uses: Map<number, "plain" | "short">;
}

const words = (text: string): Set<string> => new Set(text.split(" "));
const KEYWORDS = words(
  "abstract and as assert async await base bool boolean break byte case catch char class const continue debugger def default defer del delete do double elif else end enum except export extends extern false False final finally float fn for foreach from func function get global go goto if impl implements import in instanceof int interface internal is lambda let long loop match mod module mut namespace new nil None nonlocal not null number object of operator or out override package pass private protected pub public raise readonly ref return self set short static string struct super switch this throw throws trait True true try type typeof undefined union unsafe use using val var virtual void volatile when where while with yield",
);
const DECLARE = words("const let var val function func fn def class interface type struct enum trait mut");
const CONTROL = words("if for while switch catch with return");
const SCRIPT = words("javascript javascriptreact typescript typescriptreact vue svelte");
const TYPE_FIRST = words("java csharp c cpp dart");
const NOT_A_TYPE = words("return new else case goto throw delete import package extends break continue");
const NAME_FIRST = words("go");

export const isKeyword = (word: string): boolean => KEYWORDS.has(word);
export const isName = (word: string): boolean => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(word) && !isKeyword(word);

export function findNames(tokens: readonly Token[], language: string): Map<string, Name> {
  const partner = pairs(tokens);
  const isScript = SCRIPT.has(language);
  const at = (i: number): string => (tokens[i]?.kind === "string" || tokens[i]?.kind === "comment" ? "" : (tokens[i]?.text ?? ""));
  const isWord = (i: number): boolean => tokens[i]?.kind === "word";
  const isLineStart = (i: number): boolean => tokens[i]?.first === true || /^[;{}]$/.test(at(i - 1));

  /** The closest open bracket before each token. */
  const inside: number[] = [];
  const open: number[] = [];
  tokens.forEach((_, i) => {
    if (partner.has(i) && partner.get(i)! < i) open.pop();
    inside.push(open[open.length - 1] ?? -1);
    if (partner.has(i) && partner.get(i)! > i) open.push(i);
  });
  const endOf = (bracket: number): number => (bracket < 0 ? tokens.length : (partner.get(bracket) ?? tokens.length));

  /** The last token where the parameters in this bracket count, or undefined when they are no parameters. */
  const parameterScope = (bracket: number): number | undefined => {
    if (at(bracket) !== "(") return undefined;
    const after = endOf(bracket) + 1;
    if (isScript && at(after) === "=>") return at(after + 1) === "{" ? endOf(after + 1) : endOf(inside[bracket]!);
    const before = isWord(bracket - 1) ? bracket - 1 : bracket;
    const isFunction = /^(function|func|fn|def)$/.test(at(before - 1)) || (before === bracket && /^(function|func|fn)$/.test(at(bracket - 1)));
    const isMethod = isScript && before < bracket && !CONTROL.has(at(before)) && !isKeyword(at(before)) && at(after) === "{";
    const isTyped = TYPE_FIRST.has(language) && before < bracket && !CONTROL.has(at(before)) && at(after) === "{";
    if (!isFunction && !isMethod && !isTyped) return undefined;
    if (language === "python" || language === "ruby") return tokens.length;
    let body = after;
    while (body < tokens.length && at(body) !== "{" && at(body) !== ";") body++;
    return at(body) === "{" ? endOf(body) : undefined;
  };

  /** The last token where the name counts, or undefined when this token does not declare it. */
  const scopeAt = (i: number): number | undefined => {
    const before = at(i - 1);
    const next = at(i + 1);
    const around = inside[i]!;
    const block = endOf(around);
    if (before === "#") return isLineStart(i - 1) && /^[=;(]$/.test(next) ? block : undefined;
    if (DECLARE.has(before)) return isKeyword(next) && next !== "extends" && next !== "implements" && next !== "of" && next !== "in" ? undefined : forScope(around, block);
    if (isScript && before === "import" && next === "from") return tokens.length;
    if (before === "[" && /^(const|let|var)$/.test(at(around - 1)) || before === "," && at(around) === "[" && /^(const|let|var)$/.test(at(around - 1))) {
      return /^[,\]=]$/.test(next) ? endOf(inside[around]!) : undefined;
    }
    if (at(around) === "(" && at(around - 1) === "catch" && before === "(") return at(block + 1) === "{" ? endOf(block + 1) : undefined;
    if (isScript && next === "=>" && before !== ".") return at(i + 2) === "{" ? endOf(i + 2) : block;
    if (next === ":=" && isLineStart(i)) return block;
    if (language === "python" && ((next === "=" && around < 0 && isLineStart(i)) || (before === "for" && next === "in") || (before === "as" && next === ":"))) return block;
    const scope = parameterScope(around);
    if (scope !== undefined) {
      const isFirst = before === "(" || before === "," || before === "..." || before === "*";
      if (TYPE_FIRST.has(language)) return isWord(i - 1) && /^[,)]$/.test(next) ? scope : undefined;
      if (NAME_FIRST.has(language)) return isFirst && (isWord(i + 1) || /^(\*|\[|\.\.\.)$/.test(next)) ? scope : undefined;
      return isFirst && /^[,)=:?]$/.test(next) ? scope : undefined;
    }
    if (TYPE_FIRST.has(language) && isWord(i - 1) && !NOT_A_TYPE.has(before) && /^[=;]$/.test(next)) return block;
    return undefined;
  };
  const forScope = (around: number, block: number): number => {
    if (at(around) !== "(" || at(around - 1) !== "for") return block;
    return at(block + 1) === "{" ? endOf(block + 1) : endOf(inside[around]!);
  };

  const places = new Map<string, number[]>();
  tokens.forEach(({ kind, text }, i) => {
    if (kind === "word" && isName(text)) places.set(text, [...(places.get(text) ?? []), i]);
  });
  const names = new Map<string, Name>();
  for (const [text, all] of places) {
    const isPrivate = at(all[0]! - 1) === "#";
    const uses: Name["uses"] = new Map();
    let isCertain = true;
    let scope: number | undefined;
    for (const i of all) {
      const before = at(i - 1);
      const next = at(i + 1);
      if ((before === "#") !== isPrivate) {
        isCertain = false;
      } else if (scope === undefined) {
        scope = scopeAt(i);
        if (scope === undefined) isCertain = false;
        uses.set(i, "plain");
      } else if (isPrivate) {
        uses.set(i, "plain");
      } else if (/^(\.|\?\.|->|::)$/.test(before)) {
        // A property with the same name is another thing.
        continue;
      } else {
        const inBraces = at(inside[i]!) === "{" && /^[{,]$/.test(before);
        if (inBraces && next === ":") continue;
        if (i > scope || scopeAt(i) !== undefined) isCertain = false;
        if (inBraces && /^[,}]$/.test(next)) {
          if (!isScript) isCertain = false;
          uses.set(i, "short");
        } else uses.set(i, "plain");
        // In `const { name } = ...`, the name declares something new.
        if (at(inside[i]!) === "{" && /^(const|let|var|import)$/.test(at(inside[i]! - 1))) isCertain = false;
      }
      if (!isCertain) break;
    }
    if (isCertain) names.set(text, { declared: all[0]!, uses });
  }
  return names;
}
