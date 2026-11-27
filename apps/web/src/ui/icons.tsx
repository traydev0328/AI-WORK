/** Consistent 20px stroke icon set (original geometric drawings; no third-party brand marks). */
const P: Record<string, string> = {
  home: 'M3 10.5 10 4l7 6.5M5 9v7h4v-4h2v4h4V9',
  messenger: 'M3 5h14v9H8l-4 3v-3H3z',
  meetings: 'M10 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM4 17c0-3 3-5 6-5s6 2 6 5M3 8a2 2 0 1 1 3 1.7M17 8a2 2 0 1 0-3 1.7',
  projects: 'M3 4h6v6H3zM11 4h6v6h-6zM3 12h6v5H3zM11 12h6v5h-6z',
  tasks: 'M4 4h12v12H4zM7 10l2 2 4-4',
  ide: 'M7 6 3 10l4 4M13 6l4 4-4 4M11 4 9 16',
  terminals: 'M3 4h14v12H3zM6 8l3 2-3 2M10 13h4',
  github: 'M6 4v8M6 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 4a2 2 0 1 0 0-.01M14 8a2 2 0 1 0 0-.01M14 8c0 3-8 2-8 4',
  builds: 'M10 3l1.5 2.5 3-.5.5 3 2.5 1.5-2 2 .8 2.9-3 .3L12 17l-2-1.5L8 17l-1.3-2.8-3-.3.8-2.9-2-2L5 7.5l.5-3 3 .5z',
  tests: 'M7 3v5l-4 7a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-4-7V3M6 3h8M5.5 12h9',
  artifacts: 'M3 6l7-3 7 3v8l-7 3-7-3zM3 6l7 3 7-3M10 9v8',
  office: 'M3 17V7l7-4 7 4v10M7 17v-5h6v5M3 17h14',
  live: 'M10 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM2 10s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6',
  connections: 'M6 6a3 3 0 1 1 0 .01M14 14a3 3 0 1 1 0 .01M8.5 7.5l3 5',
  invitations: 'M3 6h14v10H3zM3 6l7 5 7-5',
  memory: 'M10 3c-4 0-6 2-6 4 0 1.5 1 2.5 1 4s-1 2-1 3c0 2 2 3 6 3s6-1 6-3c0-1-1-1.5-1-3s1-2.5 1-4c0-2-2-4-6-4zM10 3v14M7 8h6M7 12h6',
  storage: 'M4 5c0-1.1 2.7-2 6-2s6 .9 6 2v10c0 1.1-2.7 2-6 2s-6-.9-6-2zM4 5c0 1.1 2.7 2 6 2s6-.9 6-2M4 10c0 1.1 2.7 2 6 2s6-.9 6-2',
  timemachine: 'M4 10a6 6 0 1 0 2-4.5M4 3v3h3M10 7v3l2 2',
  schedule: 'M4 5h12v11H4zM4 8h12M7 3v4M13 3v4M7 11h2M11 11h2M7 14h2',
  compute: 'M5 5h10v10H5zM8 8h4v4H8zM8 2v3M12 2v3M8 15v3M12 15v3M2 8h3M2 12h3M15 8h3M15 12h3',
  devices: 'M3 4h10v8H3zM7 15h2M6 12v3M15 7h3v9h-3z',
  analytics: 'M3 17V9M8 17V5M13 17v-6M18 17V3',
  security: 'M10 2l7 3v5c0 4-3 7-7 8-4-1-7-4-7-8V5zM7 10l2 2 4-4',
  approvals: 'M4 10l4 4 8-8',
  settings: 'M10 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM10 2v2M10 16v2M2 10h2M16 10h2M4.2 4.2l1.4 1.4M14.4 14.4l1.4 1.4M4.2 15.8l1.4-1.4M14.4 5.6l1.4-1.4',
  search: 'M9 3a6 6 0 1 1 0 12A6 6 0 0 1 9 3zM13.5 13.5 17 17',
  theme: 'M10 3a7 7 0 1 0 0 14 5.5 5.5 0 0 1 0-14z',
  stop: 'M5 5h10v10H5z',
  menu: 'M3 6h14M3 10h14M3 14h14',
  plus: 'M10 4v12M4 10h12',
};
export function Icon({ name, size = 18, label }: { name: string; size?: number; label?: string }) {
  const d = P[name] ?? P.projects;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} style={{ flex: 'none' }}>
      <path d={d} />
    </svg>
  );
}
