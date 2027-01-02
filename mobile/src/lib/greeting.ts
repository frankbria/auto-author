/** "Good morning, Dana": the first word of the account's name, or none. */
export function greeting(name: string | undefined, now: Date): string {
  const hour = now.getHours();
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** "Tuesday, 12 January", in the phone's own language and calendar. */
export function todayLabel(now: Date, locale?: string): string {
  return now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
}
