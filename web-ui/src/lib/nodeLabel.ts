/** Title-case the snake_case slug for display. */
export function formatNodeLabel(label: string): string {
  return label
    .split("_")
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}
