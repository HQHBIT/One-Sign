// The On / Off pill for a connected system.
export function OnOff({ on }) {
  return on
    ? <span className="pill shrink-0" style={{ backgroundColor: "rgba(22,101,52,.10)", color: "#166534" }}>On</span>
    : <span className="pill shrink-0" style={{ backgroundColor: "rgba(15,26,46,.08)", color: "rgba(15,26,46,.55)" }}>Off</span>;
}
