export default function YuLogo({ className = "w-[70px] h-[68px] block mx-auto" }) {
  return (
    <svg
      className={className}
      viewBox="0 0 100 100"
      aria-label="YU Logo"
      role="img"
    >
      {/* Hexagon border */}
      <polygon
        points="50,5 91,27.5 91,72.5 50,95 9,72.5 9,27.5"
        fill="none"
        stroke="#000000"
        strokeWidth="2.4"
        strokeLinejoin="miter"
      />
      {/* Centered Y (sits inside the U) */}
      <polygon
        points="34,24 42.5,24 50,36.5 57.5,24 66,24 53.8,43 53.8,59 46.2,59 46.2,43"
        fill="#000000"
      />
      {/* Centered U (cradles the Y stem) */}
      <path
        d="M36,41 H43.6 V59.5 C43.6,64.2 46.1,67.2 50,67.2 C53.9,67.2 56.4,64.2 56.4,59.5 V41 H64 V60 C64,69.2 58.2,75 50,75 C41.8,75 36,69.2 36,60 Z"
        fill="#000000"
      />
    </svg>
  );
}
