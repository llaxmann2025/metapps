import { validatePayloadAgainstFields } from '../../src/modules/valve/payload.validator';
import { PayloadField } from '../../src/lib/types';

describe('Payload Validator', () => {
  describe('text field', () => {
    const field: PayloadField = {
      key: 'title', label: 'Title', widget: 'text', required: true, min_length: 3, max_length: 50,
    };

    it('passes valid text', () => {
      expect(validatePayloadAgainstFields({ title: 'Hello World' }, [field])).toEqual([]);
    });

    it('fails required missing', () => {
      const errs = validatePayloadAgainstFields({}, [field]);
      expect(errs).toHaveLength(1);
      expect(errs[0].field).toBe('title');
    });

    it('fails min_length', () => {
      const errs = validatePayloadAgainstFields({ title: 'Hi' }, [field]);
      expect(errs[0].message).toContain('at least 3');
    });

    it('fails max_length', () => {
      const errs = validatePayloadAgainstFields({ title: 'x'.repeat(60) }, [field]);
      expect(errs[0].message).toContain('at most 50');
    });

    it('passes optional empty', () => {
      const optField = { ...field, required: false };
      expect(validatePayloadAgainstFields({}, [optField])).toEqual([]);
    });
  });

  describe('number field', () => {
    const field: PayloadField = {
      key: 'amount', label: 'Amount', widget: 'number', required: true, min: 1, max: 1000,
    };

    it('passes valid number', () => {
      expect(validatePayloadAgainstFields({ amount: 500 }, [field])).toEqual([]);
    });

    it('fails below min', () => {
      const errs = validatePayloadAgainstFields({ amount: 0 }, [field]);
      expect(errs[0].message).toContain('at least 1');
    });

    it('fails above max', () => {
      const errs = validatePayloadAgainstFields({ amount: 2000 }, [field]);
      expect(errs[0].message).toContain('at most 1000');
    });

    it('fails non-number', () => {
      const errs = validatePayloadAgainstFields({ amount: 'abc' }, [field]);
      expect(errs[0].message).toContain('number');
    });
  });

  describe('select field', () => {
    const field: PayloadField = {
      key: 'priority', label: 'Priority', widget: 'select', required: true, options: ['low', 'medium', 'high'],
    };

    it('passes valid option', () => {
      expect(validatePayloadAgainstFields({ priority: 'high' }, [field])).toEqual([]);
    });

    it('fails invalid option', () => {
      const errs = validatePayloadAgainstFields({ priority: 'critical' }, [field]);
      expect(errs[0].message).toContain('one of');
    });
  });

  describe('multiselect field', () => {
    const field: PayloadField = {
      key: 'tags', label: 'Tags', widget: 'multiselect', required: false,
      options: ['a', 'b', 'c'], min_selections: 1, max_selections: 2,
    };

    it('passes valid selections', () => {
      expect(validatePayloadAgainstFields({ tags: ['a', 'b'] }, [field])).toEqual([]);
    });

    it('fails too many', () => {
      const errs = validatePayloadAgainstFields({ tags: ['a', 'b', 'c'] }, [field]);
      expect(errs[0].message).toContain('at most 2');
    });

    it('fails non-array', () => {
      const errs = validatePayloadAgainstFields({ tags: 'a' }, [field]);
      expect(errs[0].message).toContain('array');
    });
  });

  describe('multiple fields', () => {
    it('returns errors for all invalid fields', () => {
      const fields: PayloadField[] = [
        { key: 'name', label: 'Name', widget: 'text', required: true },
        { key: 'count', label: 'Count', widget: 'number', required: true, min: 1 },
      ];
      const errs = validatePayloadAgainstFields({ count: 0 }, fields);
      expect(errs).toHaveLength(2);
    });
  });
});

describe('computeEventFingerprint', () => {
  it('produces consistent hashes', async () => {
    const { computeEventFingerprint } = await import('../../src/lib/fingerprint');
    const fp1 = computeEventFingerprint('obj1', 1, { a: 1, b: 2 });
    const fp2 = computeEventFingerprint('obj1', 1, { b: 2, a: 1 });
    expect(fp1).toBe(fp2); // Key order normalised
  });

  it('differs for different sequences', async () => {
    const { computeEventFingerprint } = await import('../../src/lib/fingerprint');
    const fp1 = computeEventFingerprint('obj1', 1, { a: 1 });
    const fp2 = computeEventFingerprint('obj1', 2, { a: 1 });
    expect(fp1).not.toBe(fp2);
  });
});
