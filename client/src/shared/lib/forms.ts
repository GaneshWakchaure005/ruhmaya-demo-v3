import type { FormEvent } from 'react';

export const formValues = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return new FormData(event.currentTarget);
};
export const value = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
export const list = (input: string) => input.split(',').map(item => item.trim()).filter(Boolean);
