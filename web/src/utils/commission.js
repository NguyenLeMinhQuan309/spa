/** `{ perform_comm_type, perform_comm_value }` → `{ type, value }` (or null). */
export const commFrom = (obj, prefix) =>
  obj?.[`${prefix}_comm_type`] && obj[`${prefix}_comm_value`] != null ? { type: obj[`${prefix}_comm_type`], value: obj[`${prefix}_comm_value`] } : null

/** `{ type, value }` → `{ <prefix>_comm_type, <prefix>_comm_value }`. */
export const commTo = (prefix, c, { nullable = false } = {}) =>
  c ? { [`${prefix}_comm_type`]: c.type, [`${prefix}_comm_value`]: c.value ?? 0 } : nullable ? { [`${prefix}_comm_type`]: null, [`${prefix}_comm_value`]: null } : { [`${prefix}_comm_type`]: 'percent', [`${prefix}_comm_value`]: 0 }
