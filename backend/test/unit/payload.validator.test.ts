import { validatePayloadAgainstFields } from '../../src/modules/valve/payload.validator';
import { PayloadField } from '../../src/lib/types';

describe('Payload Validator', () => {
  describe('required fields', () => {
    it('returns error for missing required text field', () => {
      const fields: PayloadField[] = [
        { key: 'title', label: 'Title', widget: 'text', required: true },
      ];
      const errors = validatePayloadAgainstFields({}, fields);
      expect(errors).toHaveLength(1);
      expect(errors[0].field).toBe('title');
    });

    it('passes when required field is present', () => {
      const fields: PayloadField[] = [
        { key: 'title', label: 'Title', widget: 'text', required: true },
      ];
      const errors = validatePayloadAgainstFields({ title: 'My Claim' }, fields);
      expect(errors).toHaveLength(0);
    });

    it('does not error on optional empty field', () => {
      const fields: PayloadField[] = [
        { key: 'note', label: 'Note', widget: 'text', required: false },
      ];
      const errors = validatePayloadAgainstFields({}, fields);
      expect(errors).toHaveLength(0);
    });
  });

  describe('text validation', () => {
    it('enforces min_length', () => {
      const fields: PayloadField[] = [
        { key: 'desc', label: 'Description', widget: 'text', required: true, min_length: 10 },
      ];
      const errors = validatePayloadAgainstFields({ desc: 'too short' }, fields);
      expect(errors[0].message).toContain('at least 10');
    });

    it('enforces max_length', () => {
      const fields: PayloadField[] = [
        { key: 'title', label: 'Title', widget: 'text', required: true, max_length: 5 },
      ];
      const errors = validatePayloadAgainstFields({ title: 'way too long string' }, fields);
      expect(errors[0].message).toContain('at most 5');
    });

    it('enforces regex pattern', () => {
      const fields: PayloadField[] = [
        { key: 'code', label: 'Code', widget: 'text', required: true, pattern: '^[A-Z]{3}$' },
      ];
      expect(validatePayloadAgainstFields({ code: 'abc' }, fields)).toHaveLength(1);
      expect(validatePayloadAgainstFields({ code: 'ABC' }, fields)).toHaveLength(0);
    });
  });

  describe('number validation', () => {
    it('enforces min', () => {
      const fields: PayloadField[] = [
        { key: 'amount', label: 'Amount', widget: 'number', required: true, min: 0.01 },
      ];
      expect(validatePayloadAgainstFields({ amount: 0 }, fields)).toHaveLength(1);
      expect(validatePayloadAgainstFields({ amount: 10 }, fields)).toHaveLength(0);
    });

    it('rejects NaN', () => {
      const fields: PayloadField[] = [
        { key: 'qty', label: 'Qty', widget: 'number', required: true },
      ];
      const errors = validatePayloadAgainstFields({ qty: 'not a number' }, fields);
      expect(errors[0].message).toContain('number');
    });
  });

  describe('select validation', () => {
    it('rejects value not in options', () => {
      const fields: PayloadField[] = [
        { key: 'cat', label: 'Category', widget: 'select', required: true, options: ['A', 'B', 'C'] },
      ];
      const errors = validatePayloadAgainstFields({ cat: 'D' }, fields);
      expect(errors).toHaveLength(1);
    });

    it('accepts valid option', () => {
      const fields: PayloadField[] = [
        { key: 'cat', label: 'Category', widget: 'select', required: true, options: ['A', 'B'] },
      ];
      expect(validatePayloadAgainstFields({ cat: 'A' }, fields)).toHaveLength(0);
    });
  });

  describe('multiselect validation', () => {
    it('enforces min_selections', () => {
      const fields: PayloadField[] = [
        { key: 'tags', label: 'Tags', widget: 'multiselect', required: true,
          options: ['a','b','c'], min_selections: 2 },
      ];
      expect(validatePayloadAgainstFields({ tags: ['a'] }, fields)).toHaveLength(1);
      expect(validatePayloadAgainstFields({ tags: ['a','b'] }, fields)).toHaveLength(0);
    });
  });

  describe('checkbox validation', () => {
    it('requires true for required checkbox', () => {
      const fields: PayloadField[] = [
        { key: 'ack', label: 'Acknowledge', widget: 'checkbox', required: true },
      ];
      expect(validatePayloadAgainstFields({ ack: false }, fields)).toHaveLength(1);
      expect(validatePayloadAgainstFields({ ack: true }, fields)).toHaveLength(0);
    });
  });

  describe('date validation', () => {
    it('rejects invalid date', () => {
      const fields: PayloadField[] = [
        { key: 'dt', label: 'Date', widget: 'date', required: true },
      ];
      expect(validatePayloadAgainstFields({ dt: 'not-a-date' }, fields)).toHaveLength(1);
    });

    it('accepts valid ISO date', () => {
      const fields: PayloadField[] = [
        { key: 'dt', label: 'Date', widget: 'date', required: true },
      ];
      expect(validatePayloadAgainstFields({ dt: '2026-02-22' }, fields)).toHaveLength(0);
    });
  });

  describe('computed fields', () => {
    it('skips computed fields (not submitted)', () => {
      const fields: PayloadField[] = [
        { key: 'total', label: 'Total', widget: 'computed', required: false },
      ];
      expect(validatePayloadAgainstFields({}, fields)).toHaveLength(0);
    });
  });
});
