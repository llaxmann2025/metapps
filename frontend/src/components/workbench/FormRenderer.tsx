import { UseFormRegister, UseFormSetValue, FieldErrors } from 'react-hook-form';
import { useState, useEffect } from 'react';
import type { PayloadField } from '../../types';
import { api } from '../../lib/api';

interface Props {
  fields: PayloadField[];
  register: UseFormRegister<Record<string, unknown>>;
  setValue: UseFormSetValue<Record<string, unknown>>;
  errors: FieldErrors<Record<string, unknown>>;
  values: Record<string, unknown>;
}

export default function FormRenderer({ fields, register, setValue, errors, values }: Props) {
  return (
    <div className="space-y-4">
      {fields.map((field) => (
        <FieldRenderer
          key={field.key}
          field={field}
          register={register}
          setValue={setValue}
          error={errors[field.key]?.message as string | undefined}
          value={values[field.key]}
        />
      ))}
    </div>
  );
}

function FieldRenderer({
  field, register, setValue, error, value,
}: {
  field: PayloadField;
  register: UseFormRegister<Record<string, unknown>>;
  setValue: UseFormSetValue<Record<string, unknown>>;
  error?: string;
  value: unknown;
}) {
  const { key, label, widget, required, placeholder, hint } = field;

  const labelEl = (
    <label htmlFor={key} className="label">
      {label}{required && <span className="text-red-600 dark:text-red-400 ml-1">*</span>}
    </label>
  );

  let inputEl: React.ReactNode;

  switch (widget) {
    case 'text':
    case 'user_picker':
      inputEl = (
        <input
          id={key}
          {...register(key, {
            required: required ? `${label} is required` : false,
            minLength: field.min_length ? { value: field.min_length, message: `Min ${field.min_length} chars` } : undefined,
            maxLength: field.max_length ? { value: field.max_length, message: `Max ${field.max_length} chars` } : undefined,
            pattern: field.pattern ? { value: new RegExp(field.pattern), message: `${label} format invalid` } : undefined,
          })}
          className="input"
          placeholder={placeholder}
        />
      );
      break;

    case 'textarea':
      inputEl = (
        <textarea
          id={key}
          {...register(key, { required: required ? `${label} is required` : false })}
          className="input resize-none"
          rows={field.rows ?? 3}
          placeholder={placeholder}
        />
      );
      break;

    case 'number':
    case 'currency':
      inputEl = (
        <div className="flex items-center gap-2">
          {field.prefix && <span className="text-slate-400 dark:text-slate-600 text-sm">{field.prefix}</span>}
          <input
            id={key}
            type="number"
            {...register(key, {
              required: required ? `${label} is required` : false,
              valueAsNumber: true,
              min: field.min !== undefined ? { value: field.min, message: `Min ${field.min}` } : undefined,
              max: field.max !== undefined ? { value: field.max, message: `Max ${field.max}` } : undefined,
            })}
            className="input"
            step={field.step ?? (widget === 'currency' ? '0.01' : '1')}
            placeholder={placeholder}
          />
          {field.suffix && <span className="text-slate-400 dark:text-slate-600 text-sm">{field.suffix}</span>}
        </div>
      );
      break;

    case 'date':
    case 'datetime':
      inputEl = (
        <input
          id={key}
          type={widget === 'datetime' ? 'datetime-local' : 'date'}
          {...register(key, { required: required ? `${label} is required` : false })}
          className="input"
          min={field.min_date}
          max={field.max_date}
        />
      );
      break;

    case 'select':
      inputEl = (
        <DynamicSelect
          field={field}
          register={register}
        />
      );
      break;

    case 'multiselect':
      inputEl = (
        <div className="grid grid-cols-2 gap-2">
          {field.options?.map((opt) => {
            const selected = Array.isArray(value) ? (value as string[]).includes(opt) : false;
            return (
              <label key={opt} className={`flex items-center gap-2 px-3 py-2 rounded border cursor-pointer text-sm transition-colors ${selected ? 'border-blue-400 bg-blue-50 text-blue-300' : 'border-slate-300 text-slate-500 hover:border-slate-300'}`}>
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={(e) => {
                    const current = Array.isArray(value) ? [...(value as string[])] : [];
                    const next = e.target.checked ? [...current, opt] : current.filter((v) => v !== opt);
                    setValue(key, next);
                  }}
                  className="sr-only"
                />
                {opt}
              </label>
            );
          })}
        </div>
      );
      break;

    case 'checkbox':
      return (
        <div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              id={key}
              type="checkbox"
              {...register(key, { required: required ? `${label} must be acknowledged` : false })}
              className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-gray-700 bg-slate-100 dark:bg-gray-800 text-blue-600 dark:text-blue-400"
            />
            <span className="text-sm text-slate-600 dark:text-slate-600">{label}{required && <span className="text-red-600 dark:text-red-400 ml-1">*</span>}</span>
          </label>
          {hint && <p className="text-xs text-slate-500 dark:text-slate-500 mt-1 ml-7">{hint}</p>}
          {error && <p className="field-error ml-7">{error}</p>}
        </div>
      );

    case 'file':
      inputEl = (
        <input
          id={key}
          type="file"
          accept={field.accepted_types?.join(',')}
          multiple={(field.max_files ?? 1) > 1}
          onChange={(e) => setValue(key, e.target.files ? Array.from(e.target.files).map((f) => f.name) : [])}
          className="input"
        />
      );
      break;

    case 'computed':
      return null;

    default:
      inputEl = (
        <input
          id={key}
          {...register(key)}
          className="input"
          placeholder={placeholder}
        />
      );
  }

  return (
    <div>
      {labelEl}
      {inputEl}
      {hint && <p className="text-xs text-slate-500 dark:text-slate-500 mt-1">{hint}</p>}
      {error && <p className="field-error">{error}</p>}
    </div>
  );
}

// DynamicSelect: handles both static options[] and options_from (fetched from API)
function DynamicSelect({
  field,
  register,
}: {
  field: PayloadField;
  register: UseFormRegister<Record<string, unknown>>;
}) {
  const { key, label, required, options, options_from } = field;
  const [dynamicOptions, setDynamicOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!options_from) return;
    setLoading(true);
    api.get<{ ok: boolean; data: string[] }>(`/api/v1/fields/options?source=${options_from}`)
      .then((res) => setDynamicOptions(res.data.data))
      .catch(() => setDynamicOptions([]))
      .finally(() => setLoading(false));
  }, [options_from]);

  const resolvedOptions = options_from ? dynamicOptions : (options ?? []);

  return (
    <select
      id={key}
      {...register(key, { required: required ? `${label} is required` : false })}
      className="input"
      disabled={loading}
    >
      <option value="">{loading ? 'Loading…' : '— Select —'}</option>
      {resolvedOptions.map((opt) => (
        <option key={opt} value={opt}>{opt}</option>
      ))}
    </select>
  );
}
