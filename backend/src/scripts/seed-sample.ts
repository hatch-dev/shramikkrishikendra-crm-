/**
 * DEVELOPMENT ONLY: loads realistic sample customers, products and orders so the screens have data.
 *
 *   node dist/scripts/seed-sample.js          load sample data (refuses if already loaded)
 *   node dist/scripts/seed-sample.js --clear  remove all sample data
 *
 * Safety:
 * - Refuses to run when NODE_ENV=production.
 * - Sample WooCommerce IDs start at 9,000,000 so they never collide with real store IDs.
 * - Every sample customer carries the tag "Sample data"; emails use example.com.
 * - Every sample mobile number is put on the suppression list ("Sample data — never contact"),
 *   so no campaign can ever message these numbers, even after a WhatsApp provider is connected.
 * - No campaigns, recipients or WhatsApp delivery data are created: those only come from real sends.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { env } from '../config/env.js';

const SAMPLE_TAG = 'Sample data';
const SUPPRESSION_REASON = 'Sample data — never contact';
const BASE = 9_000_000;

// Deterministic PRNG so every run produces the same data set.
let seed = 20261216;
function rnd() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));
function weighted<T>(items: readonly (readonly [T, number])[]): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of items) {
    r -= w;
    if (r <= 0) return v;
  }
  return items[items.length - 1]![0];
}

interface Region {
  state: string;
  code: string;
  weight: number;
  districts: { name: string; pin: number; villages: string[] }[];
  first: { m: string[]; f: string[] };
  last: { m: string[]; f: string[] };
  crops: string[];
  language: string;
}

const REGIONS: Region[] = [
  {
    state: 'Punjab',
    code: 'PB',
    weight: 30,
    districts: [
      { name: 'Ludhiana', pin: 141, villages: ['Khanna', 'Samrala', 'Ikolaha', 'Jagraon', 'Raikot'] },
      { name: 'Bathinda', pin: 151, villages: ['Rampura Phul', 'Talwandi Sabo', 'Maur', 'Goniana'] },
      { name: 'Patiala', pin: 147, villages: ['Rajpura', 'Nabha', 'Samana', 'Patran'] },
      { name: 'Sangrur', pin: 148, villages: ['Sunam', 'Dhuri', 'Lehragaga', 'Malerkotla'] },
      { name: 'Moga', pin: 142, villages: ['Baghapurana', 'Nihal Singh Wala', 'Dharamkot'] },
      { name: 'Amritsar', pin: 143, villages: ['Ajnala', 'Majitha', 'Rayya', 'Jandiala'] },
      { name: 'Jalandhar', pin: 144, villages: ['Nakodar', 'Phillaur', 'Shahkot', 'Adampur'] },
      { name: 'Firozpur', pin: 152, villages: ['Zira', 'Guru Har Sahai', 'Makhu'] },
    ],
    first: { m: ['Gurpreet', 'Harjit', 'Balwinder', 'Kuldeep', 'Manpreet', 'Jaswinder', 'Sukhdev', 'Rajinder', 'Gurmeet', 'Harpreet', 'Amarjit', 'Paramjit', 'Lakhwinder', 'Baljit', 'Satnam'], f: ['Harjit', 'Simranjit', 'Manjit', 'Rajwinder', 'Navneet', 'Kulwinder'] },
    last: { m: ['Singh', 'Sandhu', 'Gill', 'Brar', 'Dhillon', 'Virk', 'Sidhu', 'Grewal', 'Randhawa', 'Bajwa'], f: ['Kaur'] },
    crops: ['Wheat', 'Paddy', 'Maize'],
    language: 'Punjabi',
  },
  {
    state: 'Haryana',
    code: 'HR',
    weight: 22,
    districts: [
      { name: 'Karnal', pin: 132, villages: ['Gharaunda', 'Nilokheri', 'Assandh', 'Indri'] },
      { name: 'Hisar', pin: 125, villages: ['Hansi', 'Barwala', 'Adampur', 'Uklana'] },
      { name: 'Kurukshetra', pin: 136, villages: ['Pehowa', 'Shahabad', 'Ladwa', 'Thanesar'] },
      { name: 'Sirsa', pin: 125, villages: ['Dabwali', 'Ellenabad', 'Rania', 'Kalanwali'] },
      { name: 'Jind', pin: 126, villages: ['Narwana', 'Safidon', 'Julana', 'Uchana'] },
    ],
    first: { m: ['Rakesh', 'Sunil', 'Rajesh', 'Satbir', 'Jagdish', 'Naresh', 'Ramesh', 'Surender', 'Dharambir', 'Ajit'], f: ['Sunita', 'Kamlesh', 'Santosh', 'Poonam'] },
    last: { m: ['Malik', 'Chaudhary', 'Sheoran', 'Dahiya', 'Hooda', 'Punia', 'Saini', 'Yadav'], f: ['Devi', 'Rani'] },
    crops: ['Wheat', 'Paddy', 'Mustard', 'Cotton'],
    language: 'Hindi',
  },
  {
    state: 'Uttar Pradesh',
    code: 'UP',
    weight: 16,
    districts: [
      { name: 'Meerut', pin: 250, villages: ['Mawana', 'Sardhana', 'Hastinapur', 'Kharkhoda'] },
      { name: 'Muzaffarnagar', pin: 251, villages: ['Budhana', 'Khatauli', 'Jansath', 'Shahpur'] },
      { name: 'Bareilly', pin: 243, villages: ['Aonla', 'Baheri', 'Faridpur', 'Nawabganj'] },
      { name: 'Agra', pin: 282, villages: ['Kheragarh', 'Fatehabad', 'Bah', 'Etmadpur'] },
    ],
    first: { m: ['Ramesh', 'Vijay', 'Rajendra', 'Om Prakash', 'Shyam', 'Ashok', 'Mukesh', 'Pradeep'], f: ['Sunita', 'Geeta', 'Rekha', 'Asha'] },
    last: { m: ['Yadav', 'Tyagi', 'Chauhan', 'Kumar', 'Sharma', 'Verma', 'Baliyan'], f: ['Devi'] },
    crops: ['Wheat', 'Sugarcane', 'Paddy', 'Potato'],
    language: 'Hindi',
  },
  {
    state: 'Madhya Pradesh',
    code: 'MP',
    weight: 9,
    districts: [
      { name: 'Indore', pin: 452, villages: ['Depalpur', 'Sanwer', 'Mhow', 'Hatod'] },
      { name: 'Ujjain', pin: 456, villages: ['Tarana', 'Badnagar', 'Mahidpur', 'Khachrod'] },
      { name: 'Sehore', pin: 466, villages: ['Ashta', 'Ichhawar', 'Budhni', 'Nasrullaganj'] },
    ],
    first: { m: ['Rajesh', 'Mahendra', 'Dinesh', 'Kailash', 'Santosh', 'Bharat'], f: ['Kamla', 'Radha', 'Savitri'] },
    last: { m: ['Patel', 'Thakur', 'Rajput', 'Meena', 'Verma', 'Choudhary'], f: ['Bai', 'Devi'] },
    crops: ['Soybean', 'Wheat', 'Gram'],
    language: 'Hindi',
  },
  {
    state: 'Rajasthan',
    code: 'RJ',
    weight: 8,
    districts: [
      { name: 'Sri Ganganagar', pin: 335, villages: ['Suratgarh', 'Raisinghnagar', 'Padampur', 'Karanpur'] },
      { name: 'Kota', pin: 324, villages: ['Ramganj Mandi', 'Sangod', 'Digod', 'Itawa'] },
      { name: 'Jaipur', pin: 303, villages: ['Chomu', 'Phagi', 'Sambhar', 'Kotputli'] },
    ],
    first: { m: ['Mohan', 'Bhanwar', 'Ramniwas', 'Hanuman', 'Gopal', 'Jagmal'], f: ['Bhanwari', 'Lali', 'Kamla'] },
    last: { m: ['Lal', 'Singh', 'Choudhary', 'Jat', 'Meena', 'Godara'], f: ['Devi'] },
    crops: ['Mustard', 'Wheat', 'Cotton', 'Gram'],
    language: 'Hindi',
  },
  {
    state: 'Maharashtra',
    code: 'MH',
    weight: 9,
    districts: [
      { name: 'Jalgaon', pin: 425, villages: ['Chopda', 'Yawal', 'Raver', 'Amalner'] },
      { name: 'Nagpur', pin: 441, villages: ['Katol', 'Saoner', 'Umred', 'Ramtek'] },
      { name: 'Yavatmal', pin: 445, villages: ['Pusad', 'Wani', 'Darwha', 'Ner'] },
      { name: 'Akola', pin: 444, villages: ['Akot', 'Balapur', 'Murtizapur', 'Telhara'] },
    ],
    first: { m: ['Anil', 'Sachin', 'Ganesh', 'Prakash', 'Vitthal', 'Sandeep', 'Dnyaneshwar'], f: ['Sunanda', 'Mangal', 'Vandana'] },
    last: { m: ['Patil', 'Jadhav', 'Pawar', 'Shinde', 'Deshmukh', 'Wankhede', 'Thakre'], f: ['Patil', 'Jadhav', 'Pawar'] },
    crops: ['Cotton', 'Soybean'],
    language: 'Marathi',
  },
  {
    state: 'Gujarat',
    code: 'GJ',
    weight: 6,
    districts: [
      { name: 'Rajkot', pin: 360, villages: ['Gondal', 'Jetpur', 'Dhoraji', 'Upleta'] },
      { name: 'Amreli', pin: 365, villages: ['Savarkundla', 'Rajula', 'Babra', 'Lathi'] },
      { name: 'Bhavnagar', pin: 364, villages: ['Mahuva', 'Palitana', 'Talaja', 'Sihor'] },
    ],
    first: { m: ['Kiran', 'Mahesh', 'Bhavesh', 'Jayesh', 'Ramesh', 'Hitesh'], f: ['Hansa', 'Jaya', 'Manisha'] },
    last: { m: ['Patel', 'Desai', 'Rabari', 'Ahir', 'Bhalala', 'Vaghasiya'], f: ['Patel', 'Ben'] },
    crops: ['Cotton', 'Groundnut'],
    language: 'Gujarati',
  },
];

interface ProductDef {
  name: string;
  sku: string;
  category: string;
  crops: string[];
  months: number[]; // peak buying months (1–12)
  variations: { label: string; price: number }[];
}

const PRODUCTS: ProductDef[] = [
  { name: 'HD-3086 Wheat Seed', sku: 'WS-3086', category: 'Seeds', crops: ['Wheat'], months: [10, 11, 12], variations: [{ label: '40 kg bag', price: 2950 }, { label: '20 kg bag', price: 1550 }, { label: '10 kg bag', price: 820 }] },
  { name: 'HD-2967 Wheat Seed', sku: 'WS-2967', category: 'Seeds', crops: ['Wheat'], months: [10, 11], variations: [{ label: '40 kg bag', price: 2750 }, { label: '20 kg bag', price: 1450 }] },
  { name: 'PR-126 Paddy Seed 10 kg', sku: 'PS-126', category: 'Seeds', crops: ['Paddy'], months: [5, 6], variations: [{ label: '10 kg bag', price: 1560 }] },
  { name: 'Pusa Basmati 1121 Paddy Seed', sku: 'PS-1121', category: 'Seeds', crops: ['Paddy'], months: [5, 6], variations: [{ label: '10 kg bag', price: 1890 }, { label: '5 kg bag', price: 990 }] },
  { name: 'Bt Cotton Seed 475 g', sku: 'CS-BT', category: 'Seeds', crops: ['Cotton'], months: [4, 5, 6], variations: [{ label: 'Hybrid A', price: 864 }, { label: 'Hybrid B', price: 880 }, { label: 'Hybrid C', price: 910 }, { label: 'Hybrid D', price: 930 }] },
  { name: 'RH-725 Mustard Seed 1 kg', sku: 'MS-725', category: 'Seeds', crops: ['Mustard'], months: [9, 10], variations: [{ label: '1 kg pack', price: 420 }] },
  { name: 'Bio NPK Granules', sku: 'BF-NPK', category: 'Fertilisers', crops: ['Wheat', 'Paddy', 'Cotton', 'Sugarcane', 'Soybean'], months: [6, 7, 10, 11], variations: [{ label: '25 kg', price: 1350 }, { label: '10 kg', price: 780 }] },
  { name: 'Zinc Sulphate 5 kg', sku: 'FZ-5', category: 'Fertilisers', crops: ['Paddy', 'Wheat'], months: [6, 7], variations: [{ label: '5 kg', price: 550 }] },
  { name: 'DAP 50 kg', sku: 'FD-50', category: 'Fertilisers', crops: ['Wheat', 'Mustard', 'Gram'], months: [10, 11], variations: [{ label: '50 kg bag', price: 1350 }] },
  { name: 'Organic Vermicompost 40 kg', sku: 'FO-40', category: 'Fertilisers', crops: ['Potato', 'Sugarcane', 'Wheat'], months: [2, 3, 9], variations: [{ label: '40 kg bag', price: 480 }] },
  { name: 'Knapsack Sprayer 16 L', sku: 'EQ-KS16', category: 'Equipment', crops: ['Cotton', 'Paddy', 'Soybean'], months: [3, 6, 7], variations: [{ label: 'Manual', price: 3180 }] },
  { name: 'Battery Sprayer 16 L', sku: 'EQ-BS16', category: 'Equipment', crops: ['Cotton', 'Wheat'], months: [3, 7, 8], variations: [{ label: '8 Ah battery', price: 4650 }, { label: '12 Ah battery', price: 5400 }] },
  { name: 'Drip Irrigation Kit (1 acre)', sku: 'EQ-DRIP1', category: 'Equipment', crops: ['Cotton', 'Sugarcane', 'Groundnut'], months: [2, 3, 4], variations: [{ label: '1 acre', price: 18500 }] },
  { name: 'Pendimethalin Herbicide 1 L', sku: 'CP-PEN1', category: 'Crop protection', crops: ['Wheat', 'Cotton', 'Soybean'], months: [7, 11], variations: [{ label: '1 L', price: 650 }] },
  { name: 'Imidacloprid Insecticide 100 ml', sku: 'CP-IMI100', category: 'Crop protection', crops: ['Cotton', 'Paddy', 'Groundnut'], months: [7, 8, 9], variations: [{ label: '100 ml', price: 320 }] },
];

const CATEGORIES = ['Seeds', 'Fertilisers', 'Equipment', 'Crop protection'];

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to load sample data: NODE_ENV=production.');
    process.exit(1);
  }
  const e = env();
  if (e.NODE_ENV === 'production') {
    console.error('Refusing to load sample data: NODE_ENV=production.');
    process.exit(1);
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: e.DATABASE_URL }) });
  try {
    if (process.argv.includes('--clear')) await clear(prisma);
    else await load(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

async function clear(prisma: PrismaClient) {
  const tag = await prisma.tag.findUnique({ where: { name: SAMPLE_TAG } });
  const ids = tag ? (await prisma.customerTag.findMany({ where: { tagId: tag.id }, select: { customerId: true } })).map((r) => r.customerId) : [];
  await prisma.$transaction(
    async (tx) => {
      const orders = await tx.order.deleteMany({ where: { OR: [{ wooOrderId: { gte: BASE } }, { customerId: { in: ids } }] } });
      await tx.campaignRecipient.updateMany({ where: { customerId: { in: ids } }, data: { customerId: null } });
      await tx.duplicatePair.deleteMany({ where: { OR: [{ customerAId: { in: ids } }, { customerBId: { in: ids } }] } });
      await tx.mergeRecord.deleteMany({ where: { OR: [{ survivorId: { in: ids } }, { mergedId: { in: ids } }] } });
      await tx.customer.updateMany({ where: { mergedIntoId: { in: ids } }, data: { mergedIntoId: null } });
      const customers = await tx.customer.deleteMany({ where: { id: { in: ids } } });
      const supp = await tx.suppression.deleteMany({ where: { reason: SUPPRESSION_REASON } });
      const products = await tx.product.deleteMany({ where: { wooProductId: { gte: BASE } } });
      await tx.productCategory.deleteMany({ where: { wooCategoryId: { gte: BASE } } });
      const imports = await tx.importJob.deleteMany({ where: { fileName: { startsWith: 'Sample data' } } });
      if (tag) await tx.tag.delete({ where: { id: tag.id } });
      await tx.setting.deleteMany({ where: { key: 'sample_data' } });
      console.log(`Removed sample data: ${customers.count} customers, ${orders.count} orders, ${products.count} products, ${supp.count} suppressions, ${imports.count} import batch(es).`);
    },
    { timeout: 120000 },
  );
  console.log('Custom field definitions and other tags were kept (they are configuration, not sample records).');
}

async function load(prisma: PrismaClient) {
  if (await prisma.setting.findUnique({ where: { key: 'sample_data' } })) {
    console.log('Sample data is already loaded. Run with --clear first to reload it.');
    return;
  }
  const admin = await prisma.user.findFirst({ orderBy: { createdAt: 'asc' } });
  const now = Date.now();
  const DAY = 86400000;

  // Custom field definitions shown in the wireframes.
  const fieldDefs = [
    { key: 'crop_type', label: 'Crop type', type: 'MULTI_SELECT' as const, options: ['Wheat', 'Paddy', 'Cotton', 'Sugarcane', 'Mustard', 'Maize', 'Soybean', 'Gram', 'Potato', 'Groundnut'], sortOrder: 1 },
    { key: 'land_holding', label: 'Land holding (acres)', type: 'NUMBER' as const, options: [], sortOrder: 2 },
    { key: 'preferred_language', label: 'Preferred language', type: 'SELECT' as const, options: ['Punjabi', 'Hindi', 'English', 'Marathi', 'Gujarati'], sortOrder: 3 },
  ];
  for (const f of fieldDefs) await prisma.customFieldDefinition.upsert({ where: { key: f.key }, create: f, update: {} });

  // Categories, products, variations
  const catIds = new Map<string, string>();
  for (const [i, name] of CATEGORIES.entries()) {
    const c = await prisma.productCategory.create({ data: { wooCategoryId: BASE + i + 1, name, slug: name.toLowerCase().replace(/\s+/g, '-') } });
    catIds.set(name, c.id);
  }
  const products: (ProductDef & { id: string; vars: { id: string; wooId: number; label: string; price: number }[]; wooId: number })[] = [];
  let varSeq = BASE + 100_001;
  for (const [i, p] of PRODUCTS.entries()) {
    const prices = p.variations.map((v) => v.price);
    const created = await prisma.product.create({
      data: {
        wooProductId: BASE + i + 1,
        name: p.name,
        sku: p.sku,
        type: p.variations.length > 1 ? 'variable' : 'simple',
        status: 'publish',
        priceMin: Math.min(...prices),
        priceMax: Math.max(...prices),
        categories: { create: [{ categoryId: catIds.get(p.category)! }] },
      },
    });
    const vars = [];
    for (const v of p.variations) {
      const wooId = varSeq++;
      const pv = await prisma.productVariation.create({ data: { wooVariationId: wooId, productId: created.id, label: v.label, sku: `${p.sku}-${v.label.replace(/\W+/g, '').toUpperCase()}`, price: v.price } });
      vars.push({ id: pv.id, wooId, label: v.label, price: v.price });
    }
    products.push({ ...p, id: created.id, vars, wooId: BASE + i + 1 });
  }

  // Tags
  const tagNames = [SAMPLE_TAG, 'Wheat', 'Paddy', 'Cotton', 'High value', 'Drip interest', 'Kisan Mela 2026', 'Dealer referral'];
  const tagIds = new Map<string, string>();
  for (const t of tagNames) {
    const existing = await prisma.tag.findFirst({ where: { name: { equals: t, mode: 'insensitive' } } });
    tagIds.set(t, (existing ?? (await prisma.tag.create({ data: { name: t } }))).id);
  }

  // Sample import batch so consent verification by batch can be tried.
  const importJob = await prisma.importJob.create({
    data: {
      fileName: 'Sample data – kisan_mela_ludhiana_2026.xlsx',
      storedPath: 'imports/sample-data-not-stored',
      status: 'COMPLETED',
      uploadedById: admin?.id,
      uploadedByName: admin?.name ?? 'System',
      headers: ['Kisan Name', 'Phone', 'Village', 'Zila', 'Rajya', 'Pin', 'Fasal'],
      consentStatus: 'UNVERIFIED',
      startedAt: new Date(now - 30 * DAY),
      finishedAt: new Date(now - 30 * DAY + 600000),
      createdAt: new Date(now - 30 * DAY),
    },
  });

  // Customers
  const N = 400;
  const seqRows = await prisma.$queryRaw<{ v: bigint }[]>`SELECT nextval(pg_get_serial_sequence('customers', 'seq')) AS v FROM generate_series(1, ${N + 6})`;
  const seqs = seqRows.map((r) => Number(r.v));
  const usedMobiles = new Set<string>();
  const newMobile = () => {
    for (;;) {
      const m = `+91${pick(['9', '8', '7', '6'])}${String(int(0, 999999999)).padStart(9, '0')}`;
      if (!usedMobiles.has(m)) {
        usedMobiles.add(m);
        return m;
      }
    }
  };

  interface C {
    data: Prisma.CustomerCreateManyInput;
    region: Region;
    tags: string[];
    orders: number;
  }
  const customers: C[] = [];
  let wooCust = BASE + 1;
  for (let i = 0; i < N; i++) {
    const region = weighted(REGIONS.map((r) => [r, r.weight] as const));
    const district = pick(region.districts);
    const female = rnd() < 0.18;
    const first = pick(female ? region.first.f : region.first.m);
    const last = pick(female ? region.last.f : region.last.m);
    const source = weighted([
      ['WOO_REGISTERED', 45],
      ['WOO_GUEST', 25],
      ['EXCEL_IMPORT', 24],
      ['MANUAL', 6],
    ] as const);
    const createdAt = new Date(now - int(20, 1000) * DAY);
    const crops = [...new Set([pick(region.crops), ...(rnd() < 0.5 ? [pick(region.crops)] : [])])];
    const consent =
      source === 'WOO_REGISTERED'
        ? weighted([['OPTED_IN', 70], ['NOT_GIVEN', 25], ['OPTED_OUT', 5]] as const)
        : source === 'WOO_GUEST'
          ? weighted([['OPTED_IN', 40], ['NOT_GIVEN', 60]] as const)
          : source === 'EXCEL_IMPORT'
            ? weighted([['UNVERIFIED', 85], ['OPTED_IN', 15]] as const)
            : weighted([['OPTED_IN', 80], ['NOT_GIVEN', 20]] as const);
    const validMobile = rnd() > 0.03;
    const mobile = validMobile ? newMobile() : `+91${int(1000000, 5999999)}`;
    const village = pick(district.villages);
    const seq = seqs[i]!;
    const tags = [SAMPLE_TAG, ...crops.filter((c) => ['Wheat', 'Paddy', 'Cotton'].includes(c))];
    if (rnd() < 0.06) tags.push('Drip interest');
    if (source === 'EXCEL_IMPORT' && rnd() < 0.6) tags.push('Kisan Mela 2026');
    const orders = source === 'WOO_REGISTERED' ? weighted([[1, 30], [2, 20], [3, 14], [5, 14], [8, 10], [12, 8], [18, 4]] as const) : source === 'WOO_GUEST' ? weighted([[1, 70], [2, 22], [3, 8]] as const) : source === 'MANUAL' ? weighted([[0, 40], [1, 30], [2, 30]] as const) : weighted([[0, 75], [1, 18], [3, 7]] as const);
    customers.push({
      region,
      tags,
      orders,
      data: {
        id: randomUUID(),
        seq,
        code: `CUST-${String(seq).padStart(5, '0')}`,
        fullName: `${first} ${last}`,
        mobile,
        mobileValid: validMobile,
        email: source === 'WOO_REGISTERED' || rnd() < 0.15 ? `${first}.${last}.${i}`.toLowerCase().replace(/\s+/g, '') + '@example.com' : null,
        source,
        wooCustomerId: source === 'WOO_REGISTERED' ? wooCust++ : null,
        address: `${pick(['VPO', 'Village', 'Ward No. ' + int(1, 15) + ','])} ${village}${rnd() < 0.4 ? ', near ' + pick(['Grain Market', 'Gurudwara', 'Bus Stand', 'Primary School', 'Cooperative Society']) : ''}`,
        city: village,
        district: district.name,
        state: region.state,
        pincode: String(district.pin * 1000 + int(1, 99)),
        cropTypes: crops,
        customFields: { land_holding: int(1, 30), preferred_language: rnd() < 0.8 ? region.language : 'Hindi', crop_type: crops },
        consentStatus: consent,
        consentSource: consent === 'OPTED_IN' ? (source.startsWith('WOO') ? 'WooCommerce checkout opt-in' : source === 'MANUAL' ? 'Shop register' : 'Kisan Mela consent form') : source === 'EXCEL_IMPORT' ? `Excel import batch #${importJob.batchNo}` : null,
        consentAt: consent === 'OPTED_IN' ? createdAt : null,
        consentEvidence: consent === 'OPTED_IN' ? (source.startsWith('WOO') ? 'Checkout consent record' : 'Signed form on file') : null,
        optedOutAt: consent === 'OPTED_OUT' ? new Date(createdAt.getTime() + 60 * DAY) : null,
        optOutReason: consent === 'OPTED_OUT' ? 'Replied “Stop promotions”' : null,
        importJobId: source === 'EXCEL_IMPORT' ? importJob.id : null,
        assignedToId: null,
        createdAt,
      },
    });
  }

  // A few near-duplicates for the duplicate review screen.
  const dupSources = customers.filter((c) => c.data.source === 'WOO_REGISTERED' && c.data.mobileValid).slice(0, 6);
  for (const [k, base] of dupSources.entries()) {
    const seq = seqs[N + k]!;
    const parts = base.data.fullName.split(' ');
    const variantName = k % 2 === 0 ? `${parts[0]} ${parts[1]?.[0] ?? ''}.` : base.data.fullName.replace(/ee|i/, (m) => (m === 'ee' ? 'i' : 'ee'));
    customers.push({
      region: base.region,
      tags: [SAMPLE_TAG],
      orders: 0,
      data: {
        ...base.data,
        id: randomUUID(),
        seq,
        code: `CUST-${String(seq).padStart(5, '0')}`,
        fullName: variantName,
        mobile: k % 2 === 0 ? base.data.mobile : newMobile(),
        email: null,
        source: 'EXCEL_IMPORT',
        wooCustomerId: null,
        address: base.data.city,
        consentStatus: 'UNVERIFIED',
        consentSource: `Excel import batch #${importJob.batchNo}`,
        consentAt: null,
        consentEvidence: null,
        optedOutAt: null,
        optOutReason: null,
        importJobId: importJob.id,
        createdAt: new Date(now - int(10, 40) * DAY),
      },
    });
  }

  await prisma.customer.createMany({ data: customers.map((c) => c.data) });
  await prisma.customerTag.createMany({ data: customers.flatMap((c) => c.tags.map((t) => ({ customerId: c.data.id!, tagId: tagIds.get(t)! }))), skipDuplicates: true });
  await prisma.consentRecord.createMany({
    data: customers.map((c) => ({ customerId: c.data.id!, status: c.data.consentStatus!, source: c.data.consentSource ?? 'Sample data', evidence: c.data.consentEvidence ?? null, recordedAt: c.data.createdAt as Date })),
  });
  // Safety: sample numbers can never be messaged.
  await prisma.suppression.createMany({
    data: [...new Set(customers.map((c) => c.data.mobile!).filter(Boolean))].map((mobile) => ({ mobile, reason: SUPPRESSION_REASON, source: 'SYSTEM', addedBy: 'Sample data seed' })),
    skipDuplicates: true,
  });

  // Notes
  const noteTexts = ['Called about wheat seed delivery. Wants 2 more bags before 20 Dec.', 'Grows wheat and paddy; interested in drip kits.', 'Prefers delivery after 5 pm.', 'Asked about Bt cotton hybrids for next season.', 'Visited the Kisan Mela stall; wants a sprayer demo.'];
  await prisma.customerNote.createMany({
    data: customers.filter(() => rnd() < 0.12).map((c) => ({ customerId: c.data.id!, authorId: admin?.id ?? null, body: pick(noteTexts), createdAt: new Date(now - int(1, 200) * DAY) })),
  });

  // Orders over the last 14 months, biased to each product's season.
  const orders: Prisma.OrderCreateManyInput[] = [];
  const items: Prisma.OrderItemCreateManyInput[] = [];
  const events: Prisma.OrderStatusEventCreateManyInput[] = [];
  const refunds: Prisma.OrderRefundCreateManyInput[] = [];
  let wooOrder = BASE + 1;
  let lineId = BASE + 1;
  let refundId = BASE + 1;
  const start = now - 425 * DAY;
  for (const c of customers) {
    const regionCrops = new Set(c.data.cropTypes as string[]);
    const suitable = products.filter((p) => p.crops.some((x) => regionCrops.has(x)) || (p.category !== 'Seeds' && rnd() < 0.3));
    const pool = suitable.length ? suitable : products;
    const firstAllowed = Math.max(start, (c.data.createdAt as Date).getTime());
    for (let k = 0; k < c.orders; k++) {
      const main = pick(pool);
      // pick a date in one of the product's peak months, falling back to anywhere
      let placed = firstAllowed + rnd() * (now - firstAllowed);
      for (let t = 0; t < 6; t++) {
        const cand = firstAllowed + rnd() * (now - firstAllowed);
        const m = new Date(cand + 330 * 60000).getUTCMonth() + 1;
        if (main.months.includes(m)) {
          placed = cand;
          break;
        }
      }
      const placedAt = new Date(placed);
      const age = now - placed;
      const status =
        age < 3 * DAY
          ? weighted([['processing', 50], ['pending', 25], ['on-hold', 10], ['completed', 15]] as const)
          : weighted([['completed', 84], ['cancelled', 5], ['refunded', 4], ['failed', 4], ['processing', 3]] as const);
      const lines = [main, ...(rnd() < 0.35 ? [pick(pool)] : []), ...(rnd() < 0.12 ? [pick(products)] : [])].filter((p, idx, arr) => arr.indexOf(p) === idx);
      const orderId = randomUUID();
      let subtotal = 0;
      for (const p of lines) {
        const v = pick(p.vars);
        const qty = p.category === 'Equipment' ? 1 : int(1, 4);
        const total = v.price * qty;
        subtotal += total;
        items.push({ id: randomUUID(), orderId, wooLineId: lineId++, productId: p.id, variationId: p.vars.length > 1 ? v.id : null, wooProductId: p.wooId, wooVariationId: p.vars.length > 1 ? v.wooId : null, name: p.name, sku: p.sku, variationLabel: p.vars.length > 1 ? v.label : null, quantity: qty, price: v.price, total });
      }
      const shipping = subtotal > 5000 ? 0 : pick([100, 150, 200]);
      const total = subtotal + shipping;
      let refundTotal = 0;
      if (status === 'refunded') refundTotal = total;
      else if (status === 'completed' && rnd() < 0.04) refundTotal = Math.round(total * 0.3);
      if (refundTotal) {
        refunds.push({ id: randomUUID(), orderId, wooRefundId: refundId++, amount: refundTotal, reason: status === 'refunded' ? 'Customer cancelled after dispatch' : 'Damaged bag on delivery', refundedAt: new Date(Math.min(now - 3600000, placed + int(2, 20) * DAY)) });
      }
      const [fn, ...ln] = String(c.data.fullName).split(' ');
      const isGuest = c.data.source !== 'WOO_REGISTERED';
      const billing = { first_name: fn, last_name: ln.join(' '), address_1: c.data.address, city: c.data.city, state: c.region.code, postcode: c.data.pincode, country: 'IN', phone: String(c.data.mobile ?? '').replace('+91', ''), email: c.data.email ?? '' };
      const wooId = wooOrder++;
      orders.push({
        id: orderId,
        wooOrderId: wooId,
        number: String(wooId),
        status,
        currency: 'INR',
        total,
        subtotal,
        shippingTotal: shipping,
        refundTotal,
        paymentMethodTitle: weighted([['Cash on delivery', 55], ['UPI', 30], ['Card / net banking', 15]] as const),
        customerId: c.data.id!,
        wooCustomerId: isGuest ? null : (c.data.wooCustomerId ?? null),
        isGuest,
        billing,
        shipping: billing,
        billingName: c.data.fullName as string,
        billingPhone: c.data.mobile ?? null,
        billingEmail: c.data.email ?? null,
        billingState: c.region.state,
        placedAt,
        paidAt: ['completed', 'processing', 'refunded'].includes(status) ? new Date(placed + 3600000) : null,
        completedAt: status === 'completed' || status === 'refunded' ? new Date(Math.min(placed + int(2, 6) * DAY, Date.now())) : null,
        wooModifiedAt: new Date(Math.min(placed + DAY, Date.now())),
        syncedAt: new Date(Math.min(placed + DAY, Date.now())),
      });
      const history: [string, number][] = [['pending', 0]];
      if (['processing', 'completed', 'refunded', 'on-hold'].includes(status)) history.push(['processing', 180000]);
      if (status === 'on-hold') history.push(['on-hold', 3600000]);
      if (['completed', 'refunded'].includes(status)) history.push(['completed', int(2, 6) * DAY]);
      if (status === 'refunded') history.push(['refunded', int(7, 20) * DAY]);
      if (status === 'cancelled') history.push(['cancelled', int(1, 3) * DAY]);
      if (status === 'failed') history.push(['failed', 600000]);
      for (const [s, off] of history) events.push({ id: randomUUID(), orderId, status: s, at: new Date(Math.min(now, placed + off)), source: 'sample' });
    }
  }
  for (let i = 0; i < orders.length; i += 1000) await prisma.order.createMany({ data: orders.slice(i, i + 1000) });
  for (let i = 0; i < items.length; i += 2000) await prisma.orderItem.createMany({ data: items.slice(i, i + 2000) });
  for (let i = 0; i < events.length; i += 2000) await prisma.orderStatusEvent.createMany({ data: events.slice(i, i + 2000) });
  if (refunds.length) await prisma.orderRefund.createMany({ data: refunds });

  // Purchase stats, using the configured report rules (same SQL as CustomerStatsService).
  const reportRow = await prisma.setting.findUnique({ where: { key: 'reports' } });
  const salesStatuses = ((reportRow?.value as { salesStatuses?: string[] } | undefined)?.salesStatuses ?? ['completed', 'processing']) as string[];
  const highValue = Number((reportRow?.value as { highValueThreshold?: number } | undefined)?.highValueThreshold ?? 50000);
  const ids = customers.map((c) => c.data.id!);
  await prisma.$executeRaw`
    UPDATE customers c SET
      "orderCount" = s.cnt, "totalSpend" = s.spend, "maxOrderValue" = s.mx, "firstOrderAt" = s.first_at, "lastOrderAt" = s.last_at
    FROM (
      SELECT cu.id,
        count(o.id) FILTER (WHERE o.status = ANY(${salesStatuses}::text[]))::int AS cnt,
        coalesce(sum(o.total - o."refundTotal") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])), 0) AS spend,
        coalesce(max(o.total) FILTER (WHERE o.status = ANY(${salesStatuses}::text[])), 0) AS mx,
        min(o."placedAt") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])) AS first_at,
        max(o."placedAt") FILTER (WHERE o.status = ANY(${salesStatuses}::text[])) AS last_at
      FROM customers cu LEFT JOIN orders o ON o."customerId" = cu.id
      WHERE cu.id = ANY(${ids}::uuid[])
      GROUP BY cu.id
    ) s WHERE c.id = s.id`;
  const high = await prisma.customer.findMany({ where: { id: { in: ids }, totalSpend: { gte: highValue } }, select: { id: true } });
  await prisma.customerTag.createMany({ data: high.map((h) => ({ customerId: h.id, tagId: tagIds.get('High value')! })), skipDuplicates: true });

  await prisma.importJob.update({
    where: { id: importJob.id },
    data: { totalRows: customers.filter((c) => c.data.importJobId).length, createdCount: customers.filter((c) => c.data.importJobId).length, processedRows: customers.filter((c) => c.data.importJobId).length, validRows: customers.filter((c) => c.data.importJobId).length },
  });
  await prisma.setting.upsert({
    where: { key: 'sample_data' },
    create: { key: 'sample_data', value: { seededAt: new Date().toISOString(), customers: customers.length, orders: orders.length, products: products.length } },
    update: { value: { seededAt: new Date().toISOString(), customers: customers.length, orders: orders.length, products: products.length } },
  });
  console.log(`Loaded sample data: ${customers.length} customers, ${orders.length} orders (${refunds.length} refunds), ${products.length} products, ${high.length} high-value. All sample mobiles are on the suppression list.`);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
