/**
 * JSON shape for WHM documents. Keeps createdAt so the screens can group by day.
 * @param {import('mongoose').Schema} schema
 */
const whmJson = (schema) => {
  schema.set('toJSON', {
    virtuals: true,
    transform(doc, ret) {
      ret.id = ret._id != null ? String(ret._id) : ret.id;
      delete ret._id;
      delete ret.__v;
      return ret;
    },
  });
};

export default whmJson;
