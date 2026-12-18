export type EnquiryTextField = 'name' | 'areaOfInterest';

const maxLength = 200;
const rules = {
  name: {
    label: 'Name',
    required: 'Enter your name.',
    invalid: 'Enter a name using letters, spaces, hyphens, or apostrophes.',
    pattern: /^['‘’]?\p{L}[\p{L}\p{M}]*(?:[ '‘’\u2010\u2011-]\p{L}[\p{L}\p{M}]*)*['‘’]?$/u
  },
  areaOfInterest: {
    label: 'Area of interest',
    required: 'Enter an area of interest.',
    invalid: 'Enter an area of interest that includes letters and uses common punctuation.',
    pattern: /^(?=.*\p{L})[\p{L}\p{M}\p{N}\p{Pd}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Sc} .,'"!?;:/&+%#।。，、！？：،؛؟]+$/u
  }
} satisfies Record<EnquiryTextField, { label: string; required: string; invalid: string; pattern: RegExp }>;

export function validateEnquiryText(field: EnquiryTextField, input: unknown) {
  const { label, required, invalid, pattern } = rules[field];
  if (typeof input !== 'string' || !/\S/.test(input)) return { message: required };
  if (/\s{2,}/.test(input)) return { message: 'Multiple consecutive spaces are not allowed' };
  const value = input.trim().replace(/\s/g, ' ');
  if (value.length > maxLength) return { message: `${label} must be ${maxLength} characters or fewer.` };
  if (!pattern.test(value)) return { message: invalid };
  return { value };
}
