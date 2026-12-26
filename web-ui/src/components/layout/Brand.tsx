import Logo from "@/components/Logo";
import { cn } from "@/lib/utils";

/** `from-sm` hides the wordmark below `sm`, where the top bar has no room for it. */
export function Brand({ wordmark = "always" }: { wordmark?: "always" | "from-sm" }) {
  return (
    <span className="flex items-center gap-2">
      <Logo size={20} />
      <span className={cn("text-[14.5px] font-[650] tracking-tight", wordmark === "from-sm" && "hidden sm:inline")}>
        ChorusKube
      </span>
    </span>
  );
}
