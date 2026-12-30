/** Drawings for people and companies that are not in the AWS icon set. */
const DRAWN: Record<string, string> = {
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.4a3.5 3.5 0 0 1 0 6.4M18.5 14.6c1.9.9 3 2.8 3 5.4',
  email: 'M3 6.5h18v12H3zM3.5 7l8.5 6.5L20.5 7',
  phone: 'M7.5 2.5h9a1 1 0 0 1 1 1v17a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1ZM10.5 18.5h3',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c5 5.5 5 12.5 0 18M12 3c-5 5.5-5 12.5 0 18',
  github: 'M9.2 20.3c-4.3 1.3-4.3-2.2-6-2.7m12 4.9v-3.3c0-1 .1-1.4-.5-2 2.9-.3 5.9-1.4 5.9-6.4a5 5 0 0 0-1.4-3.4 4.6 4.6 0 0 0-.1-3.4s-1.1-.3-3.6 1.4a12.4 12.4 0 0 0-6.5 0C6.5 3.7 5.4 4 5.4 4a4.6 4.6 0 0 0-.1 3.4A5 5 0 0 0 3.9 10.8c0 5 3 6.1 5.9 6.4-.6.6-.6 1.200-.6 2v3.3',
  module: 'M12 3 4 7.3v9.4L12 21l8-4.3V7.3L12 3ZM4 7.3l8 4.4 8-4.4M12 11.7V21',
};

export function Icon({ icon, service, size = 36 }: { icon?: string; service: string; size?: number }) {
  const drawn = icon && Object.hasOwn(DRAWN, icon) ? DRAWN[icon] : service === 'Module' ? DRAWN.module : undefined;
  if (drawn)
    return (
      <svg className="icon drawn" width={size} height={size} viewBox="-3 -3 30 30" aria-hidden="true">
        <path d={drawn} />
      </svg>
    );
  if (icon) return <img className="icon" src={`/icons/aws/${icon}.svg`} width={size} height={size} alt="" draggable={false} />;
  // other providers: the first letters of the service
  const letters = service.split(/[\s-]+/).filter((w) => /^\w/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return (
    <span className="icon letters" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {letters}
    </span>
  );
}
