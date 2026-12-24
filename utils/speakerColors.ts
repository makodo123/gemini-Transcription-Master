/** 每位講者的文字與圓點顏色；相鄰的顏色差別大，深淺色模式都看得清楚 */
export const SPEAKER_COLORS = [
  { text: 'text-indigo-700', dot: 'bg-indigo-500' },
  { text: 'text-emerald-700 dark:text-emerald-300', dot: 'bg-emerald-500' },
  { text: 'text-rose-700 dark:text-rose-300', dot: 'bg-rose-500' },
  { text: 'text-sky-700 dark:text-sky-300', dot: 'bg-sky-500' },
  { text: 'text-orange-700 dark:text-orange-300', dot: 'bg-orange-500' },
  { text: 'text-fuchsia-700 dark:text-fuchsia-300', dot: 'bg-fuchsia-500' },
  { text: 'text-teal-700 dark:text-teal-300', dot: 'bg-teal-500' },
  { text: 'text-yellow-800 dark:text-yellow-300', dot: 'bg-yellow-500' },
];

/**
 * 分配每位講者的顏色（SPEAKER_COLORS 的編號）。已經有顏色的不變，不見的讓出來，新的用還沒人用的；
 * 所以改名、逐字修改名字或插入新的段落時，其他人的顏色不會跟著跳。
 */
export const assignSpeakerColors = (previous: Map<string, number>, names: string[]): Map<string, number> => {
  const colors = new Map(names.flatMap(name => (previous.has(name) ? [[name, previous.get(name)!] as const] : [])));
  for (const name of names) {
    if (colors.has(name)) continue;
    const used = [...colors.values()];
    // 人數比顏色多時，用最少人用的
    const counts = SPEAKER_COLORS.map((_, i) => used.filter(u => u === i).length);
    colors.set(name, counts.indexOf(Math.min(...counts)));
  }
  return colors;
};
