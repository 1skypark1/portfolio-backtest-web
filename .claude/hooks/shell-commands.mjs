/** The shell-command reader of the Bash PreToolUse hooks (refuse-pattern-kill.mjs, and any later hook that judges a program call): splits a command line
 * into simple commands and says whether any of them calls a program, so the hooks read a command line the same way.
 *
 * The command is split into simple commands (at ; & | ( ) ` and newlines, outside quotes), heredoc bodies and comments are
 * skipped, and a call counts only at a command position: after VAR=value assignments and the prefixes env, nohup, exec,
 * command, builtin, time, sudo, doas, xargs, nice, `!`, `{` and shell keywords (if, then, do, else, elif, while, until; with
 * their flags), and after find's -exec/-execdir/-ok/-okdir. Words inside quotes are arguments of whatever precedes them, so
 * `git commit -m "never run pkill"` passes. With `shellStrings`, the script of `bash -c`, `sh -c`, `zsh -c` and `dash -c` (also in a
 * cluster such as -lc) is read the same way. Not parsed: backticks inside double quotes, `$(…)` inside double quotes. A command
 * it cannot parse (an unterminated quote) matches nothing. */

/** The simple commands of a shell command line, each as its list of words (quotes removed; an empty quoted word is ''; redirections left out)
 * with the operators in front of it in `before` (`&&`, `;`, a newline ...), or null when the text cannot be parsed (an unterminated quote). */
function simpleCommands(source) {
  const text = source.replace(/\\\n/g, ' ');
  const commands = [];
  const heredocs = []; // delimiters waiting for the next newline: { word, strip }
  let words = [], word = null, i = 0, before = '', target = false; // target: the next word is where a redirection goes
  const endWord = () => { if (word !== null) { if (!target) words.push(word); target = false; word = null; } };
  const endCommand = (operator = '') => {
    endWord();
    if (words.length) { commands.push(Object.assign(words, { before })); before = ''; }
    words = []; before += operator; target = false;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      word = (word ?? '') + text.slice(i + 1, end); i = end + 1; continue;
    }
    if (c === '"') {
      let j = i + 1, inner = '';
      for (;;) {
        if (j >= text.length) return null;
        if (text[j] === '\\' && j + 1 < text.length) { inner += text[j + 1]; j += 2; continue; }
        if (text[j] === '"') break;
        inner += text[j]; j += 1;
      }
      word = (word ?? '') + inner; i = j + 1; continue;
    }
    if (c === '\\') { if (i + 1 < text.length) word = (word ?? '') + text[i + 1]; i += 2; continue; }
    if (c === '#' && word === null) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; continue; }
    if (c === '\n') {
      endCommand(c); i += 1;
      for (const { word: delimiter, strip } of heredocs) {
        for (;;) {
          if (i >= text.length) break;
          let end = text.indexOf('\n', i);
          if (end < 0) end = text.length;
          const line = text.slice(i, end);
          i = Math.min(end + 1, text.length);
          if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break;
        }
      }
      heredocs.length = 0;
      continue;
    }
    if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      let j = i + 2;
      const strip = text[j] === '-';
      if (strip) j += 1;
      while (text[j] === ' ' || text[j] === '\t') j += 1;
      let delimiter = '';
      for (; j < text.length && !/[\s;&|()<>]/.test(text[j]); j += 1) {
        if (text[j] === "'" || text[j] === '"') { const end = text.indexOf(text[j], j + 1); if (end < 0) return null; delimiter += text.slice(j + 1, end); j = end; }
        else if (text[j] === '\\') { j += 1; delimiter += text[j] ?? ''; }
        else delimiter += text[j];
      }
      endWord();
      heredocs.push({ word: delimiter, strip });
      i = j; continue;
    }
    // A redirection (`2>&1`, `&>log`, `>|log`) goes with its number and its target, wherever it stands and whatever it is glued to.
    const redirection = /^(?:&>>?|[<>]+[&|]?)/.exec(text.slice(i, i + 4))?.[0];
    if (redirection) {
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      i += redirection.length;
      target = text[i] !== '('; // `<(cmd)` is a command, not a target
      continue;
    }
    if (';&|()`'.includes(c)) { endCommand(c); i += 1; continue; }
    if (c === ' ' || c === '\t') { endWord(); i += 1; continue; }
    word = (word ?? '') + c; i += 1;
  }
  endCommand();
  return commands;
}

const WRAPPERS = new Set(['env', 'nohup', 'exec', 'command', 'builtin', 'time', 'sudo', 'doas', 'xargs', 'nice', '!', '{', 'then', 'do', 'else', 'elif', 'if', 'while', 'until']);
// Flags of a wrapper that take their value as the next word.
const WRAPPER_VALUE_FLAGS = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U']), doas: new Set(['-u', '-C']),
  xargs: new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a']), env: new Set(['-u', '-S', '-C', '-P']), nice: new Set(['-n']),
};
const EXEC_FLAGS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']); // judged by base name, so /opt/homebrew/bin/bash counts

/** The index of the command word in a simple command's words: after assignments and prefixes with their flags. */
function commandStart(words) {
  let k = 0;
  while (k < words.length) {
    const w = words[k];
    if (/^[A-Za-z_]\w*=/.test(w)) { k += 1; continue; }
    if (!WRAPPERS.has(w)) break;
    k += 1;
    while (k < words.length && words[k].startsWith('-') && words[k] !== '-') {
      const flag = words[k];
      k += 1;
      if (WRAPPER_VALUE_FLAGS[w]?.has(flag) && k < words.length) k += 1;
    }
  }
  return k;
}

/** Whether one simple command (its words) calls a program for which `matches(name, args)` is true: at the command position,
 * also inside find -exec and, with `shellStrings`, inside a `sh -c` script. */
function callsProgram(words, matches, shellStrings) {
  const k = commandStart(words);
  if (k < words.length && matches(words[k], words.slice(k + 1))) return true;
  for (let at = k; at < words.length; at += 1) if (EXEC_FLAGS.has(words[at]) && callsProgram(words.slice(at + 1), matches, shellStrings)) return true;
  if (shellStrings && SHELLS.has(words[k]?.slice(words[k].lastIndexOf('/') + 1))) {
    for (let at = k + 1; at < words.length - 1; at += 1) {
      if (!words[at].startsWith('-')) break;
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(words[at])) return commandCalls(words[at + 1], matches, { shellStrings });
    }
  }
  return false;
}

/** Whether the shell command line `command` calls a program for which `matches(name, args)` is true (`name` as written, `args`
 * the words after it). False for a command line that cannot be parsed. */
export function commandCalls(command, matches, { shellStrings = false } = {}) {
  const commands = simpleCommands(command);
  return Boolean(commands?.some((words) => callsProgram(words, matches, shellStrings)));
}

/** The simple commands of a shell command line in order: the program as written, its arguments, and the operators between it
 * and the command before (`&&`, `;`, `|`, a newline, parentheses, backticks), and the words in front of the program (`if`, `!`,
 * `sudo`, assignments). Null for a command line that cannot be parsed. */
export function commandSteps(command) {
  return simpleCommands(command)?.map((words) => {
    const k = commandStart(words);
    return { name: words[k] ?? '', args: words.slice(k + 1), before: words.before, prefixes: words.slice(0, k) };
  }) ?? null;
}
