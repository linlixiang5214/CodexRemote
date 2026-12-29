export function publicDraft(s: string) {
  const clean = s
    .replace(/(?:\/Users|\/home)\/[^/\s]+/g, '~')
    .replace(/<@/g, '＜@')
    .replace(/!\[/g, '！[')
  return [...clean].length > 500 ? [...clean].slice(0, 497).join('') + '…' : clean.trim()
}
