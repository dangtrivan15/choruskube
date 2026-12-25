import type { ReactNode } from "react";
import { FileText } from "lucide-react";
import { ListRow } from "@/components/ui/ListRow";
import TruncatedText from "@/components/ui/TruncatedText";
import { formatSize } from "@/lib/utils";

interface ArtifactRowProps {
  label: ReactNode;
  size: number;
  onOpen: () => void;
}

export default function ArtifactRow({ label, size, onOpen }: ArtifactRowProps) {
  return (
    <ListRow
      render={<button type="button" />}
      onClick={onOpen}
      className="group w-full justify-start gap-2 px-3 py-2 text-left text-sm"
    >
      <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <TruncatedText>{label}</TruncatedText>
      {/* Dark muted ink on the hover wash measures 4.32:1, so a hovered row switches to foreground. */}
      <span className="ml-auto shrink-0 text-xs text-muted-foreground group-hover:text-foreground">{formatSize(size)}</span>
    </ListRow>
  );
}
