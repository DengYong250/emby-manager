// Pure data shared by the picker and the server's preset allowlist.
export const AVATAR_COLLECTIONS = [
  {
    id: 'adventurer', label: '绘本人物',
    source: 'https://www.dicebear.com/styles/adventurer/',
    credit: 'Adventurer — Lisa Wischofsky，CC BY 4.0',
    options: [
      ['adventurer-clover', '小青'], ['adventurer-cosmo', '红豆'], ['adventurer-scout', '银枝'],
      ['adventurer-kumo', '小桃'], ['adventurer-poppy', '蓝铃'], ['adventurer-miso', '麦芽'],
    ],
  },
  {
    id: 'pixel', label: '像素角色',
    source: 'https://www.dicebear.com/styles/pixel-art/',
    credit: 'Pixel Art — DiceBear，CC0 1.0',
    options: [
      ['pixel-mika', '阿洛'], ['pixel-nori', '夜行'], ['pixel-scout', '青团'],
      ['pixel-pip', '小莓'], ['pixel-cosmo', '小星'], ['pixel-bean', '蓝帽'],
    ],
  },
  {
    id: 'peeps', label: '手绘漫画',
    source: 'https://www.dicebear.com/styles/open-peeps/',
    credit: 'Open Peeps — Pablo Stanley，CC0 1.0',
    options: [
      ['peeps-mika', '白桦'], ['peeps-nori', '小墨'], ['peeps-miso', '爵士'],
      ['peeps-basil', '阿哲'], ['peeps-olive', '小橄榄'], ['peeps-echo', '可可'],
    ],
  },
  {
    id: 'cinema', label: '光影风景', source: null, credit: null,
    options: [
      ['projector', '放映机'], ['clapper', '场记板'], ['moon', '月夜'],
      ['mountain', '山脊'], ['wave', '海浪'], ['planet', '行星'],
    ],
  },
] as const

export type AvatarPresetId = (typeof AVATAR_COLLECTIONS)[number]['options'][number][0]
export const AVATAR_PRESETS = AVATAR_COLLECTIONS.flatMap(({ options }) => options.map(([id]) => id))
