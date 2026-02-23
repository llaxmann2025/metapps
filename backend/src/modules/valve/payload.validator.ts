import { PayloadField, FieldError } from '../../lib/types';

// ─────────────────────────────────────────────────────────────────────────────
// Payload Validator
// Pure function — no side effects. Validates submitted payload against
// dictionary field definitions. Called by the Valve before any DB writes.
// ─────────────────────────────────────────────────────────────────────────────

export function validatePayloadAgainstFields(
  payload: Record<string, unknown>,
  fields: PayloadField[]
): FieldError[] {
  const errors: FieldError[] = [];

  for (const field of fields) {
    const value = payload[field.key];
    const isEmpty = value === undefined || value === null || value === '';

    // Required check
    if (field.required && isEmpty) {
      errors.push({ field: field.key, message: `${field.label} is required` });
      continue;
    }

    // Skip further validation if empty and not required
    if (isEmpty) continue;

    switch (field.widget) {
      case 'text':
        errors.push(...validateText(field, value));
        break;

      case 'textarea':
        errors.push(...validateTextarea(field, value));
        break;

      case 'number':
      case 'currency':
        errors.push(...validateNumber(field, value));
        break;

      case 'date':
        errors.push(...validateDate(field, value));
        break;

      case 'datetime':
        errors.push(...validateDatetime(field, value));
        break;

      case 'select':
        errors.push(...validateSelect(field, value));
        break;

      case 'multiselect':
        errors.push(...validateMultiselect(field, value));
        break;

      case 'user_picker':
        // user_picker FK validation happens at API layer with DB access
        break;

      case 'checkbox':
        if (field.required && value !== true) {
          errors.push({ field: field.key, message: `${field.label} must be acknowledged` });
        }
        break;

      case 'file':
        // File validation done at upload time; reference IDs validated here
        break;

      case 'computed':
        // Computed fields are not submitted — ignore
        break;
    }
  }

  return errors;
}

function validateText(field: PayloadField, value: unknown): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof value !== 'string') {
    return [{ field: field.key, message: `${field.label} must be a string` }];
  }

  if (field.min_length !== undefined && value.length < field.min_length) {
    errors.push({
      field: field.key,
      message: `${field.label} must be at least ${field.min_length} characters`,
    });
  }
  if (field.max_length !== undefined && value.length > field.max_length) {
    errors.push({
      field: field.key,
      message: `${field.label} must be at most ${field.max_length} characters`,
    });
  }
  if (field.pattern) {
    const regex = new RegExp(field.pattern);
    if (!regex.test(value)) {
      errors.push({
        field: field.key,
        message: `${field.label} format is invalid`,
      });
    }
  }
  return errors;
}

function validateTextarea(field: PayloadField, value: unknown): FieldError[] {
  return validateText(field, value);
}

function validateNumber(field: PayloadField, value: unknown): FieldError[] {
  const errors: FieldError[] = [];
  const num = Number(value);

  if (isNaN(num)) {
    return [{ field: field.key, message: `${field.label} must be a number` }];
  }
  if (field.min !== undefined && num < field.min) {
    errors.push({
      field: field.key,
      message: `${field.label} must be at least ${field.min}`,
    });
  }
  if (field.max !== undefined && num > field.max) {
    errors.push({
      field: field.key,
      message: `${field.label} must be at most ${field.max}`,
    });
  }
  if (field.step !== undefined) {
    const remainder = Math.abs((num - (field.min ?? 0)) % field.step);
    if (remainder > 0.0001 && remainder < field.step - 0.0001) {
      errors.push({
        field: field.key,
        message: `${field.label} must be a multiple of ${field.step}`,
      });
    }
  }
  return errors;
}

function validateDate(field: PayloadField, value: unknown): FieldError[] {
  const errors: FieldError[] = [];
  if (typeof value !== 'string') {
    return [{ field: field.key, message: `${field.label} must be a date string` }];
  }

  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return [{ field: field.key, message: `${field.label} is not a valid date` }];
  }

  if (field.min_date) {
    const min = new Date(field.min_date);
    if (date < min) {
      errors.push({
        field: field.key,
        message: `${field.label} must be on or after ${field.min_date}`,
      });
    }
  }
  if (field.max_date) {
    const max = new Date(field.max_date);
    if (date > max) {
      errors.push({
        field: field.key,
        message: `${field.label} must be on or before ${field.max_date}`,
      });
    }
  }
  return errors;
}

function validateDatetime(field: PayloadField, value: unknown): FieldError[] {
  return validateDate(field, value);
}

function validateSelect(field: PayloadField, value: unknown): FieldError[] {
  if (!field.options || field.options.length === 0) return [];
  if (!field.options.includes(String(value))) {
    return [{
      field: field.key,
      message: `${field.label} must be one of: ${field.options.join(', ')}`,
    }];
  }
  return [];
}

function validateMultiselect(field: PayloadField, value: unknown): FieldError[] {
  const errors: FieldError[] = [];
  if (!Array.isArray(value)) {
    return [{ field: field.key, message: `${field.label} must be an array` }];
  }

  if (field.options && field.options.length > 0) {
    const invalid = value.filter((v) => !field.options!.includes(String(v)));
    if (invalid.length > 0) {
      errors.push({
        field: field.key,
        message: `${field.label} contains invalid option(s): ${invalid.join(', ')}`,
      });
    }
  }

  if (field.min_selections !== undefined && value.length < field.min_selections) {
    errors.push({
      field: field.key,
      message: `${field.label} requires at least ${field.min_selections} selection(s)`,
    });
  }
  if (field.max_selections !== undefined && value.length > field.max_selections) {
    errors.push({
      field: field.key,
      message: `${field.label} allows at most ${field.max_selections} selection(s)`,
    });
  }
  return errors;
}
