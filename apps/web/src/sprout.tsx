// The small logo: the same plant, drawn heavier so it reads at 20–28 px.
export function BudMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="bud-mark"
      viewBox="0 0 24 28"
      width={size}
      height={(size * 28) / 24}
      aria-hidden="true"
    >
      <path className="stem" d="M12 27 C12 22 13 18 12 12" />
      <path
        className="leaf"
        d="M12 21 C9 21 4.5 19 3.5 15.5 C7 15.5 10.5 17.5 12 21 Z"
      />
      <path
        className="leaf"
        d="M12.4 17 C15 16.6 19 14.6 19.8 11.6 C16.6 11.8 13.6 13.8 12.4 17 Z"
      />
      <path
        className="bud"
        d="M12 12.5 C9.6 10.5 9.6 6 12 2.5 C14.4 6 14.4 10.5 12 12.5 Z"
      />
    </svg>
  );
}
