// A line of text with what is in brackets kept on one line with its brackets: Korean text may otherwise break right after
// the opening one and leave it alone at the end of a line.

export function Bracketed({ children }: { children: string }) {
  return (
    <>
      {children.split(/(\([^()]*\))/).map((part, i) =>
        i % 2 ? (
          <span key={i} className="acct-when">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  )
}
