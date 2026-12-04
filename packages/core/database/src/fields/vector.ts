import Field from './field';
import { InvalidVectorError } from '../errors';

/**
 * Parses a vector into numbers, or throws. A vector is an array of finite numbers, or its JSON
 * text (`'[0.1, 0.2]'`, also the pgvector text format).
 */
export const toVector = (value: unknown): number[] => {
  const list = typeof value === 'string' ? JSON.parse(value) : value;

  if (!Array.isArray(list) || list.length === 0) {
    throw new InvalidVectorError('A vector must be a non-empty array of numbers');
  }

  return list.map((item) => {
    const number = typeof item === 'string' && item.trim() !== '' ? Number(item) : item;
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new InvalidVectorError(
        `A vector must only contain finite numbers, got ${JSON.stringify(item)}`
      );
    }
    return number;
  });
};

/**
 * Vectors are written as their JSON text, which is also pgvector's input format: the same value
 * fits a postgres `vector(n)` column and a sqlite or mysql JSON column.
 */
export default class VectorField extends Field {
  toDB(value: unknown) {
    if (value == null) {
      return null;
    }

    return JSON.stringify(toVector(value));
  }

  fromDB(value: unknown) {
    if (value == null) {
      return value;
    }

    try {
      return toVector(value);
    } catch {
      return value;
    }
  }
}
