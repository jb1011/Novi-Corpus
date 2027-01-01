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

/** Two arrows closing in: the founder can always allow less. */
export function NarrowIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M3 12h6M6.5 9l3 3-3 3M21 12h-6M17.5 9l-3 3 3 3" />
    </Icon>
  );
}

/** A pen over a line: a signature. */
export function PenIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M5 15.5L15.6 4.9a1.9 1.9 0 0 1 2.7 0l.8.8a1.9 1.9 0 0 1 0 2.7L8.5 19H5zM13.4 7.1l3.5 3.5M12 20.5h8" />
    </Icon>
  );
}

/** A pencil: this answer can be changed. Unlike the pen, it has no line to sign on. */
export function EditIcon({ size = 15 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M4.5 19.5l1-4.2L15.6 5.2a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.7 18.5zM13.6 7.2l3.2 3.2" />
    </Icon>
  );
}

/** A page anyone can read. */
export function RecordIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M6 3.5h8.5L18.5 7.5v13H6zM14 3.5V8h4.5M9 12h6.5M9 15.5h6.5" />
    </Icon>
  );
}

export function ClockIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  );
}

export function EyeIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M3 12c2.4-4 5.4-6 9-6s6.6 2 9 6c-2.4 4-5.4 6-9 6s-6.6-2-9-6z" />
      <circle cx="12" cy="12" r="2.5" />
    </Icon>
  );
}

export function CameraIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M4 8.500h3.500l1.5-2.500h6l1.5 2.500H20v10H4z" />
      <circle cx="12" cy="13" r="3" />
    </Icon>
  );
}

export function DownloadIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M12 4v10.500M7.5 10.500l4.5 4.5 4.5-4.500M5 19.500h14" />
    </Icon>
  );
}

export function PrintIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M7.5 9V4h9v5M7.5 16.500H4.500V9h15v7.500h-3M7.5 13.500h9V20h-9z" />
    </Icon>
  );
}

export function MailIcon({ size = 18 }: { size?: number }) {
  return <Icon size={size}>{CHECK_DRAWINGS.reach}</Icon>;
}

export function BankCardIcon({ size = 20 }: { size?: number }) {
  return (
    <Icon size={size}>
      <rect x="3" y="5.5" width="18" height="13" rx="2.4" />
      <path d="M3 10h18M6.5 14.500h4" />
    </Icon>
  );
}

export function WalletIcon({ size = 20 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H4.5" />
      <circle cx="16" cy="13.5" r="1.1" />
    </Icon>
  );
}

export function UpIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M12 19V5.5M6 11l6-6 6 6" />
    </Icon>
  );
}

export function SearchIcon({ size = 18 }: { size?: number }) {
  return (
    <Icon size={size}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </Icon>
  );
}

/** The device looking for the founder: four corners that close in, and a face. When it knows them,
 *  the face gives way to a tick. */
export function FaceDrawing({ state }: { state: "idle" | "looking" | "known" }) {
  return (
    <svg
      className="j-face"
      data-state={state}
      aria-hidden="true"
      viewBox="0 0 96 96"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g className="j-face-corners">
        <path d="M14 32V23a9 9 0 0 1 9-9h9" />
        <path d="M64 14h9a9 9 0 0 1 9 9v9" />
        <path d="M82 64v9a9 9 0 0 1-9 9h-9" />
        <path d="M32 82h-9a9 9 0 0 1-9-9v-9" />
      </g>
      <g className="j-face-features">
        <path d="M34 37v6M62 37v6M48 37v14h-4M36 61c6.5 6 17.5 6 24 0" />
      </g>
      <path className="j-face-tick" pathLength={1} strokeWidth="5" d="M32 50l11.5 11.5L66 37" />
    </svg>
  );
}

/** A new certificate, blank, with a place for the state's stamp. */
export function NewCompanyDrawing() {
  return (
    <svg className="j-drawing" aria-hidden="true" viewBox="0 0 72 56" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="5" width="60" height="46" rx="5" />
      <path className="j-draws" pathLength={1} d="M16 18h28" />
      <path className="j-draws" pathLength={1} d="M16 26h20" />
      <circle cx="51" cy="37" r="8" strokeDasharray="2.6 3" />
      <path className="j-draws" pathLength={1} d="M51 33.4v7.2M47.4 37h7.2" />
    </svg>
  );
}

/** A certificate that is already stamped. */
export function OwnCompanyDrawing() {
  return (
    <svg className="j-drawing" aria-hidden="true" viewBox="0 0 72 56" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="5" width="60" height="46" rx="5" />
      <path d="M16 18h28M16 26h20M16 34h14" />
      <circle cx="51" cy="37" r="8" />
      <path className="j-draws" pathLength={1} d="M47.4 37.2l2.6 2.6 4.8-5.2" />
    </svg>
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
