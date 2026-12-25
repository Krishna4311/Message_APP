import "./persona-mobile.css";
import type { MemberSlot } from "./CharacterCompanions";

export interface PersonaMobileProps {
  presence?: { A: boolean; B: boolean };
}

function MobileHead({ slot, online }: { slot: MemberSlot; online: boolean }) {
  const key = slot.toLowerCase();
  return (
    <span
      className={`persona-mobile-head persona-mobile-${key}${online ? " is-online" : ""}`}
      data-online={online ? "true" : "false"}
    >
      <span className="persona-mobile-base" />
      <span className="persona-mobile-outer" />
    </span>
  );
}

/** Featherlight flat 2D persona heads for mobile/tablet headers (<1200px).
 * Zero preserve-3d, zero filter, zero continuous animations — static faint
 * glow only in each skin's own accent color (Asura #ce9fc7, Azure #96c3cf). */
export function PersonaMobile({ presence }: PersonaMobileProps) {
  return (
    <div className="persona-mobile" aria-hidden="true">
      <MobileHead slot="A" online={Boolean(presence?.A)} />
      <MobileHead slot="B" online={Boolean(presence?.B)} />
    </div>
  );
}
