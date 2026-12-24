export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    hours ? hours + (hours === 1 ? " hour" : " hours") : "",
    rest || !hours ? rest + (rest === 1 ? " minute" : " minutes") : "",
  ]
    .filter(Boolean)
    .join(" ");
}
