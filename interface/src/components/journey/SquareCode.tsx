import { useMemo } from "react";
import { create } from "qrcode";

/** The place of the code before there is one: its three corners, and who it is about. */
export function SquareToCome() {
  return (
    <svg
      className="j-square-to-come"
      aria-hidden="true"
      viewBox="0 0 200 200"
      fill="none"
      stroke="currentColor"
      strokeWidth="5"
      strokeLinecap="round"
    >
      {[
        [22, 22],
        [136, 22],
        [22, 136],
      ].map(([x, y]) => (
        <g key={`${x} ${y}`}>
          <rect x={x} y={y} width="42" height="42" rx="11" />
          <rect x={x + 15} y={y + 15} width="12" height="12" rx="4" fill="currentColor" stroke="none" />
        </g>
      ))}
      <g className="j-square-person">
        <circle cx="100" cy="87" r="16" />
        <path d="M70 135c4-19 16-26 30-26s26 7 30 26" />
      </g>
      <path d="M156 146v.1M172 160v.1M146 172v.1M168 178v.1" strokeWidth="9" />
    </svg>
  );
}

/** The empty border a camera needs around the square, in modules. */
const QUIET = 3;

/** A code to scan. Black on white in both themes, because that is what a camera reads. */
export function SquareCode({ says, label }: { says: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = create(says, { errorCorrectionLevel: "M" });
    let path = "";
    for (let row = 0; row < modules.size; row++)
      for (let at = 0; at < modules.size; at++) {
        if (!modules.get(row, at)) continue;
        const from = at;
        while (at + 1 < modules.size && modules.get(row, at + 1)) at++;
        path += `M${from} ${row}h${at - from + 1}v1h${from - at - 1}z`;
      }
    return { size: modules.size, path };
  }, [says]);
  return (
    <svg
      className="j-square-code"
      role="img"
      aria-label={label}
      viewBox={`${-QUIET} ${-QUIET} ${size + QUIET * 2} ${size + QUIET * 2}`}
      shapeRendering="crispEdges"
    >
      <path d={path} />
    </svg>
  );
}
