const paths={
 tickets:'<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M8 9h8m-8 4h5"/>',
 menu:'<path d="M4 11h16m-14 0a6 6 0 0 1 12 0m-6-6V3m-9 8 1.4 7h15.2l1.4-7"/>',
 kitchen:'<path d="M6 14c-6-4-2-11 3-9a4 4 0 0 1 7 0c5-1 8 6 2 9v5H6zM9 13v3m3-4v4m3-3v3"/>',
 pay:'<rect x="3" y="5" width="18" height="14" rx="4"/><path d="M3 10h18m-14 5h4"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',
 minus:'<path d="M5 12h14"/>',
 search:'<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
 print:'<path d="M7 8V4h10v4M7 16H4v-7h16v7h-3M7 13h10v7H7zm9-2h1"/>',
 check:'<path d="m5 12 4 4 10-10"/>',
 arrow:'<path d="m10 6-6 6 6 6m-6-6h16"/>',
 refresh:'<path d="M19 10a7 7 0 1 0 0 4m0-9v5h-5"/>',
 close:'<path d="m6 6 12 12M6 18 18 6"/>',
 edit:'<path d="m4 20 1-5L16 4l4 4L9 19zM13 7l4 4"/>',
 cart:'<path d="M3 4h2l2 12h10l3-9H6m3 12h.01m7 0h.01"/>',
 wifi:'<path d="M3 9a15 15 0 0 1 18 0M6 13a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0m-3 3h.01"/>'
};
export const icon=(name)=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[name]??paths.menu)+'</svg>';
export const doodle=(type=0)=>[
 '<svg viewBox="0 0 100 72" aria-hidden="true"><ellipse cx="50" cy="61" rx="33" ry="6" fill="#d284652a"/><path d="M20 31h60v7c-3 13-14 21-30 21S23 51 20 38Z" fill="#fff3d7" stroke="#422e38" stroke-width="3"/><path d="M23 31q4-21 16-14 6-11 17 0 14-7 22 14" fill="#f6a075" stroke="#422e38" stroke-width="3"/><path d="M39 41h1m20 0h1m-15 3q4 4 8 0" stroke="#422e38" stroke-linecap="round" stroke-width="3"/></svg>',
 '<svg viewBox="0 0 100 72" aria-hidden="true"><ellipse cx="48" cy="61" rx="28" ry="6" fill="#6d805c26"/><path d="M70 53q-12 8-31 4c-12-3-19-12-18-22 1-11 14-16 34-14 18 2 25 8 24 16-1 6-6 9-9 16Z" fill="#ffcf63" stroke="#42313f" stroke-width="3"/><path d="M33 25c-5-10 2-15 7-12m11 11c-1-9 5-14 11-13m-23 27h1m18 0h1m-15 4q4 4 8 0" stroke="#42313f" fill="none" stroke-linecap="round" stroke-width="3"/></svg>',
 '<svg viewBox="0 0 100 72" aria-hidden="true"><ellipse cx="50" cy="63" rx="24" ry="5" fill="#907cff30"/><path d="M31 24h38l-5 35H36Z" fill="#c9a7fa" stroke="#463452" stroke-width="3"/><path d="m56 25 6-19 9-2m-37 20q16-10 32 0M43 40h1m12 0h1m-11 4q4 4 8 0" fill="none" stroke="#463452" stroke-width="3" stroke-linecap="round"/></svg>'
][type%3];
