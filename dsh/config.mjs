export const CONFIG_SPEC = [
  {key:'enabled', type:'boolean', default:true},
  {key:'mentorId', type:'string', default:''},
  {key:'projectId', type:'string', default:''},
  {key:'publicPack', type:'string', default:''},
  {key:'provider', type:'string', default:''},
  {key:'model', type:'string', default:''},
  {key:'peerModel', type:'string', default:'auto'},
  {key:'peerProvider', type:'string', default:''},
  {key:'recallAllActive', type:'boolean', default:true},
  {key:'criterionFirst', type:'boolean', default:false},
  {key:'rustRank', type:'boolean', default:false},
  {key:'reviewTopK', type:'number', default:6, min:0, max:100},
  {key:'reviewMode', type:'boolean', default:false},
  {key:'visualReview', type:'boolean', default:true},
  {key:'writingReview', type:'boolean', default:true},
  {key:'writingLayers', type:'boolean', default:true},
  {key:'writingSeparation', type:'boolean', default:true},
  {key:'writingGuard', type:'boolean', default:true},
  {key:'purposeReview', type:'boolean', default:true},
  {key:'debugLog', type:'boolean', default:false},
  {key:'taskTimeoutMs', type:'number', default:120000, min:1},
  {key:'dataDir', type:'string', default:''},
  {key:'budgetTokens', type:'number', default:0},
  {key:'reasoningEffort', type:'string', default:'off'}
];
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

function unref(value) {
  if (typeof value !== 'object' || value === null) return value;
  // volatile 的判据：写着 write symbol，而且 get 是函数
  if (VOLATILE_WRITE in value && typeof value.get === 'function') {
    try {
      return value.get();
    } catch {
      return undefined;
    }
  }
  return value;
}

function coerce(field, value) {
  value = unref(value);
  if (value === undefined || value === null) return field.default;

  if (field.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 1 || value === '1') return true;
    if (value === 'false' || value === 0 || value === '0') return false;
    return field.default;
  }

  if (field.type === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) return field.default;
    let out = n;
    if (Number.isFinite(field.min)) out = Math.max(field.min, out);
    if (Number.isFinite(field.max)) out = Math.min(field.max, out);
    return out;
  }

  // ⚠️ 别对非字符串做 String(value) —— 那正是把对象变成 "[object Object]" 的那一步。
  // 配置项不是字符串，说明上层给错了；回默认比"变成一串垃圾"好排查得多。
  return typeof value === 'string' ? value : field.default;
}

/**
 * 把原始配置（来自 `cordis.patch.yml` 的 `config:`）规整成一定合法的配置对象。
 * 身份配置读取失败时拒绝打开档案，防止回退到未隔离的历史数据。
 *
 * @param {unknown} raw
 * @returns {Record<string, any>}
 */
export function resolveConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  /** @type {Record<string, any>} */
  const out = {};
  for (const field of CONFIG_SPEC) {
    const value=src[field.key];
    if (['mentorId','projectId','publicPack'].includes(field.key) && value!==undefined) {
      const name=unref(value);
      if(typeof name!=='string')throw Error('Invalid workspace configuration: '+field.key);
      out[field.key]=name;
    } else out[field.key] = coerce(field, value);
  }
  return out;
}

/**
 * 用 schemastery 构造 Config。**只在能 import 到 schemastery 时调用。**
 *
 * 注意 `volatile` 是**链式方法**（`z.string().volatile()`），
 * 而且必须落在固定对象路径上 —— 不能嵌在数组、union、dict 里。
 *
 * @param {any} z schemastery 默认导出
 * @returns {any}
 */
export function buildSchema(z) {
  /** @type {Record<string, any>} */
  const shape = {};
  for (const f of CONFIG_SPEC) {
    let s;
    if (f.type === 'boolean') s = z.boolean();
    else if (f.type === 'number') {
      s = z.number();
      if (Number.isFinite(f.step)) s = s.step(f.step);
      if (Number.isFinite(f.min)) s = s.min(f.min);
      if (Number.isFinite(f.max)) s = s.max(f.max);
    } else s = z.string();
    shape[f.key] = s.default(f.default).volatile();
  }
  return z.object(shape);
}

