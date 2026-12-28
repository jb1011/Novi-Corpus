import type { CheckKey } from "@/lib/journey/state";

/** The drawings of the journey: one stroke, one weight. All are decoration; the words beside them
 *  say the same thing. */
function Icon({ size = 18, children }: { size?: number; children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function TickIcon({ size }: { size?: number }) {
  return (
    <Icon size={size}>
      <path className="j-tick" pathLength={1} strokeWidth="2.8" d="M5.5 12.5l4.3 4.3L18.5 7.6" />
    </Icon>
  );
}

/** A lock whose bow lifts when `open`. */
export function LockIcon({ open, size = 16 }: { open: boolean; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="j-lock"
      data-open={open}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path className="j-lock-bow" d="M8 11V8a4 4 0 0 1 8 0v3" />
      <rect x="5" y="11" width="14" height="9.5" rx="2.4" />
    </svg>
  );
}

export function ShieldIcon({ size }: { size?: number }) {
  return (
    <Icon size={size}>
      <path className="j-shield" pathLength={1} d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
    </Icon>
  );
}

const CHECK_DRAWINGS: Record<CheckKey, React.ReactNode> = {
  person: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5.5 19.5c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5" />
    </>
  ),
  residence: (
    <>
      <path d="M12 21c4.5-4.7 6.5-8 6.5-11a6.5 6.5 0 0 0-13 0c0 3 2 6.3 6.5 11z" />
      <circle cx="12" cy="10" r="2.2" />
    </>
  ),
  identity: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.4" />
      <circle cx="8.7" cy="11" r="1.9" />
      <path d="M5.9 15.7c.6-1.3 1.6-1.9 2.8-1.9s2.2.6 2.8 1.9M14.5 10h3.5M14.5 13.5h3.5" />
    </>
  ),
  reach: (
    <>
      <rect x="3.5" y="6" width="17" height="12.5" rx="2.4" />
      <path d="M4.5 8l7.5 5.5L19.5 8" />
    </>
  ),
};

export function CheckIcon({ check, size = 15 }: { check: CheckKey; size?: number }) {
  return <Icon size={size}>{CHECK_DRAWINGS[check]}</Icon>;
}

export function MoonIcon() {
  return (
    <Icon size={15}>
      <path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z" />
    </Icon>
  );
}

export function SunIcon() {
  return (
    <Icon size={15}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
    </Icon>
  );
}

export function ChevronIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M6.5 9.5l5.5 5.5 5.5-5.5" />
    </Icon>
  );
}

export function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Icon>
  );
}

/** The courthouse of Novi Corpus, from `public/home/mark.svg`, in the colour of the text. */
export function CourthouseShape() {
  return (
    <>
      <path
        fillRule="evenodd"
        d="M16.88 34.82L50 16.42L83.12 34.82ZM45.032 24.7H46.688A1.288 1.288 0 0 1 47.976 25.988V28.932A1.288 1.288 0 0 1 46.688 30.22H45.032A1.288 1.288 0 0 1 43.744 28.932V25.988A1.288 1.288 0 0 1 45.032 24.7ZM53.312 24.7H54.968A1.288 1.288 0 0 1 56.256 25.988V28.932A1.288 1.288 0 0 1 54.968 30.22H53.312A1.288 1.288 0 0 1 52.024 28.932V25.988A1.288 1.288 0 0 1 53.312 24.7Z"
      />
      <path d="M16.88 37.12H83.12V41.26H16.88ZM25.16 44.02H32.52V70.7H25.16ZM39.266 44.02H46.626V70.7H39.266ZM53.374 44.02H60.734V70.7H53.374ZM67.48 44.02H74.84V70.7H67.48ZM18.72 73.46H81.28V77.6H18.72ZM14.12 79.44H85.88V83.58H14.12Z" />
    </>
  );
}

export function Courthouse(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg aria-hidden="true" viewBox="14.12 16.42 71.76 67.16" fill="currentColor" {...props}>
      <CourthouseShape />
    </svg>
  );
}
