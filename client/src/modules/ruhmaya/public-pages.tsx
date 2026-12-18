import { validContact } from '../../../../server/src/ruhmaya/contact-validation.js';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { validateEnquiryText } from '../../../../server/src/ruhmaya/enquiry-validation.js';
import { api, ApiError } from './api.js';
import type { FieldIssue } from './api.js';
import { useIntakeReceipts } from './intake-receipts.js';
import type { IntakeReceipt } from './intake-receipts.js';
import { useNavigation } from './navigation.js';
import { paths } from './routes.js';
import { SessionOfferings } from './SessionOfferings.js';
import { contact, offerings } from './content/index.js';
import { useSessions } from './session.js';
import { Action, ActionLink, Field, FieldGroup, Notice, Page, Panel, RequestError, focusValidation, issue, money, useFormAction, useResource } from './ui.js';
import type { IntakeAnswer } from './ui.js';

export type Service = {
  id: string; name: string; description: string | null; amountMinor: number; currency: 'INR';
  priceBasis: 'session' | 'programme' | null; durationMinutes: number | null; sessionCount: number | null;
  programmeWeeks: number | null; intakeRequired: boolean | null; schedulingEligible: boolean; pendingTerms: string[];
};

// Labels and the "I am interested in" options are the client's (content/contact.ts, plan §3.7).
const enquiryFields = [
  { key: 'name', label: contact.form.name, length: undefined, autoComplete: 'name' },
  { key: 'email', label: contact.form.email, length: 254, autoComplete: 'email' },
  { key: 'areaOfInterest', label: contact.form.interest, length: undefined },
  { key: 'message', label: contact.form.message, length: 5000 }
] as const;

export function EnquiryForm() {
  const action = useFormAction();
  const [receipt, setReceipt] = useState<string>();
  if (receipt) return <Notice tone="success"><strong>Enquiry received</strong><p>Reference {receipt}</p></Notice>;
  return <form className="rm-form" noValidate onSubmit={event => {
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body = Object.fromEntries(enquiryFields.map(({ key }) => [key, fields.get(key)]));
    const issues: FieldIssue[] = [];
    for (const key of ['name', 'areaOfInterest'] as const) {
      const result = validateEnquiryText(key, body[key]);
      if (result.value === undefined) issues.push({ path: key, code: 'custom', message: result.message });
      else body[key] = result.value;
    }
    if (issues.length) {
      event.preventDefault();
      flushSync(() => action.setError(new ApiError(400, 'VALIDATION', 'Check the submitted fields.', undefined, issues)));
      focusValidation(form);
      return;
    }
    void action.perform(async signal => {
      const result = await api<{ enquiryId: string; status: 'accepted' }>('/api/public/enquiries', { method: 'POST', body, signal });
      setReceipt(result.enquiryId);
    }, { event });
  }}>
    <RequestError error={action.error}/>
    {enquiryFields.map(({ key, label, length, ...field }) => <Field key={key} label={label} error={issue(action.error, key)}>
      {props => key === 'message'
        ? <textarea {...props} name={key} required maxLength={length} rows={5} readOnly={action.pending}/>
        : key === 'areaOfInterest'
        ? <select {...props} name={key} required defaultValue="" disabled={action.pending}>
          <option value="" disabled/>
          {contact.form.interests.map(option => <option key={option}>{option}</option>)}
        </select>
        : <input {...props} {...field} name={key} required maxLength={length} readOnly={action.pending} type={key === 'email' ? 'email' : 'text'}/>}
    </Field>)}
    <div className="rm-actions"><Action type="submit" disabled={action.pending}>{action.pending ? 'Sending…' : contact.form.submit}</Action></div>
  </form>;
}

export function EnquiryPage() {
  return <Page title="Send an enquiry" intro="Tell us what you’d like to explore with RUHMAYA." narrow>
    <div className="rm-panel"><EnquiryForm/></div>
  </Page>;
}

type QuestionBase = {
  id: string;
  label: string;
  required: boolean;
  sectionId?: string;
  description?: string;
  placeholder?: string;
};
type Question = QuestionBase & (
  | { type: 'short_text'; maxLength: number }
  | { type: 'text'; maxLength: number }
  | { type: 'choice'; options: string[] }
  | { type: 'multi_choice'; options: string[]; minSelections?: number; maxSelections?: number }
  | { type: 'rating'; min: number; max: number }
  | { type: 'boolean' }
);
type FormSection = {
  id: string;
  title: string;
  description?: string;
  scaleTitle?: string;
  scale?: string[];
};
type IntakeForm = {
  serviceId: string;
  version: string;
  title?: string;
  subtitle?: string;
  welcome?: { heading: string; body: string };
  sections?: FormSection[];
  consent: string;
  disclaimer?: { heading: string; paragraphs: string[] };
  closing?: string[];
  questions: Question[];
};
type Answers = Record<string, IntakeAnswer>;
const hasAnswer = (answers: Answers, id: string) => Object.hasOwn(answers, id);

function compatibleAnswers(form: IntakeForm, answers: Answers) {
  return Object.fromEntries(form.questions.flatMap(question => {
    if (!hasAnswer(answers, question.id)) return [];
    const value = answers[question.id];
    let valid = false;
    if (question.type === 'boolean') {
      valid = typeof value === 'boolean';
    } else if (question.type === 'choice') {
      valid = typeof value === 'string' && question.options.includes(value);
    } else if (question.type === 'multi_choice') {
      valid = Array.isArray(value) &&
        value.every(item => typeof item === 'string' && question.options.includes(item)) &&
        (question.maxSelections === undefined || value.length <= question.maxSelections);
    } else if (question.type === 'rating') {
      valid = typeof value === 'number' && Number.isInteger(value) && value >= question.min && value <= question.max;
    } else {
      valid = typeof value === 'string' && value.length <= question.maxLength;
    }
    return valid ? [[question.id, value]] : [];
  }));
}

function IntakeToast({ message }: { message: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 6500);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? <div className="rm-intake-toast" role="alert">
    <span>{message}</span>
    <button type="button" aria-label="Dismiss notification" onClick={() => setVisible(false)}>×</button>
  </div> : null;
}

export function IntakeFields({ serviceId, onAccepted, schedulingEligible = true }: {
  serviceId: string;
  onAccepted?: (receipt: { serviceId: string; intakeId: string; receiptToken?: string }) => void;
  schedulingEligible?: boolean;
}) {
  const { client } = useSessions();
  const receipts = useIntakeReceipts();
  const navigation = useNavigation();
  const [revision, refresh] = useState(0);
  const [step, setStep] = useState(0);
  const [validate, setValidate] = useState(0);
  const stepHeading = useRef<HTMLDivElement>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [consentVersion, setConsentVersion] = useState<string>();
  const [closingCopy, setClosingCopy] = useState<string[]>();
  const [receipt, setReceipt] = useState(() => onAccepted ? undefined : receipts.get(serviceId));
  const action = useFormAction();
  const form = useResource(signal => receipt ? Promise.resolve(undefined)
    : api<IntakeForm>('/api/public/intake/' + encodeURIComponent(serviceId), { signal }), serviceId + ':' + !!receipt, revision);
  if (receipt) {
    const booking = paths.book(serviceId);
    return <div className="rm-stack">
      <Notice tone="success"><strong>Intake received</strong><p>Reference {receipt.intakeId}</p></Notice>
      {closingCopy?.length ? <div className="rm-intake-closing">{closingCopy.map((line, idx) =>
        <p key={idx} className={idx === closingCopy.length - 1 ? 'rm-intake-brand-line' : undefined}>{line}</p>)}</div> : null}
      {onAccepted ? null : schedulingEligible && navigation.available(booking)
        ? <div className="rm-actions"><ActionLink href={booking}>Continue to booking</ActionLink></div>
        : <p className="rm-muted">Online booking is currently unavailable.</p>}
    </div>;
  }
  if (form.loading) return <Notice>Loading intake form…</Notice>;
  if (!form.data) return <><RequestError error={form.error}/><div className="rm-actions">
    <Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action>
    <ActionLink href={paths.enquiry} tone="secondary">Send an enquiry</ActionLink>
  </div></>;
  const current = form.data;
  const visibleAnswers = compatibleAnswers(current, answers);

  const pages: { section?: FormSection; questions: Question[] }[] = [];
  const sections = current.sections ?? [];
  for (const section of [...sections, undefined]) {
    const questions = current.questions.filter(question => section
      ? question.sectionId === section.id
      : !sections.some(item => item.id === question.sectionId));
    const size = questions.every(question => question.type === 'rating') ? 4 : 2;
    for (let i = 0; i < questions.length; i += size) {
      pages.push({ section, questions: questions.slice(i, i + size) });
    }
  }
  const page = pages[step];
  const section = page?.section;

  function goToStep(next: number) {
    setValidate(0);
    setStep(next);
    requestAnimationFrame(() => {
      stepHeading.current?.focus({ preventScroll: true });
      stepHeading.current?.scrollIntoView({ block: 'start' });
    });
  }

  function questionError(question: Question, check = Boolean(validate)) {
    const value = visibleAnswers[question.id];
    if (check) {
      const empty = value === undefined || (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length);
      if (empty && question.required) {
        if (question.type === 'rating') return 'Select a rating.';
        if (question.type === 'choice' || question.type === 'multi_choice') return 'Select an option.';
        return 'Please enter an answer.';
      }
      if (!empty && question.id === 'contact' && typeof value === 'string' && !validContact(value.trim(), 254)) {
        return 'Please enter a valid mobile number or email.';
      }
      if (!empty && Array.isArray(value) && question.type === 'multi_choice' &&
          question.minSelections && value.length < question.minSelections) {
        return `Select at least ${question.minSelections} options.`;
      }
    }
    return issue(action.error, 'answers.' + question.id);
  }

  const invalidQuestion = page?.questions.find(question => questionError(question));
  const consentError = !page && validate && consentVersion !== current.version
    ? 'Please confirm consent before submitting.' : issue(action.error, 'consent');
  const toast = invalidQuestion ? invalidQuestion.label + ' — ' + questionError(invalidQuestion)
    : consentError || (action.error instanceof Error ? action.error.message : undefined);

  function change(id: string, value?: IntakeAnswer) {
    action.setError(undefined);
    setAnswers(previous => {
      const next = { ...compatibleAnswers(current, previous) };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  }

  function toggleMultiChoice(question: Extract<Question, { type: 'multi_choice' }>, option: string, checked: boolean) {
    action.setError(undefined);
    setAnswers(previous => {
      const next = { ...compatibleAnswers(current, previous) };
      const existing = Array.isArray(next[question.id]) ? next[question.id] as string[] : [];
      if (checked) {
        if (existing.includes(option)) return next;
        if (question.maxSelections !== undefined && existing.length >= question.maxSelections) return next;
        next[question.id] = question.options.filter(item => item === option || existing.includes(item));
      } else {
        const updated = existing.filter(item => item !== option);
        if (updated.length) next[question.id] = updated;
        else delete next[question.id];
      }
      return next;
    });
  }

  function renderQuestion(question: Question) {
    const fieldError = questionError(question);
    const hint = [question.description, question.required ? undefined : 'Optional'].filter(Boolean).join(' · ') || undefined;
    if (question.type === 'short_text') {
      return <Field key={question.id} label={question.label} hint={hint} error={fieldError}>
        {props => <input {...props} type="text" required={question.required} maxLength={question.maxLength}
          placeholder={question.placeholder} readOnly={action.pending}
          value={hasAnswer(visibleAnswers, question.id) ? String(visibleAnswers[question.id]) : ''}
          onChange={event => change(question.id, event.target.value)}/>}
      </Field>;
    }
    if (question.type === 'text') {
      return <Field key={question.id} label={question.label} hint={hint} error={fieldError}>
        {props => <textarea {...props} rows={3} required={question.required} maxLength={question.maxLength}
          placeholder={question.placeholder} readOnly={action.pending}
          value={hasAnswer(visibleAnswers, question.id) ? String(visibleAnswers[question.id]) : ''}
          onChange={event => change(question.id, event.target.value)}/>}
      </Field>;
    }
    if (question.type === 'boolean') {
      return <Field key={question.id} label={question.label} hint={hint} error={fieldError}>
        {props => <select {...props} required={question.required} disabled={action.pending}
          value={hasAnswer(visibleAnswers, question.id) ? String(visibleAnswers[question.id]) : ''}
          onChange={event => change(question.id, event.target.value === '' ? undefined : event.target.value === 'true')}>
          <option value="">Choose an answer</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>}
      </Field>;
    }
    if (question.type === 'choice') {
      const selected = hasAnswer(visibleAnswers, question.id) ? String(visibleAnswers[question.id]) : undefined;
      return <FieldGroup key={question.id} label={question.label} hint={hint} error={fieldError}>
        {groupProps => <div className="rm-choice-list">
          {question.options.map((option, index) => <label key={option} className="rm-choice-option">
            <input type="radio" name={groupProps.id} value={option} checked={selected === option}
              required={question.required} disabled={action.pending}
              aria-invalid={index === 0 ? groupProps['aria-invalid'] : undefined}
              aria-describedby={groupProps['aria-describedby']}
              onChange={() => change(question.id, option)}/>
            <span>{option}</span>
          </label>)}
        </div>}
      </FieldGroup>;
    }
    if (question.type === 'multi_choice') {
      const raw = visibleAnswers[question.id];
      const selected = Array.isArray(raw) ? raw : [];
      const atLimit = question.maxSelections !== undefined && selected.length >= question.maxSelections;
      return <FieldGroup key={question.id} label={question.label} hint={hint} error={fieldError}>
        {groupProps => <div className="rm-choice-list">
          {question.options.map((option, index) => {
            const isChecked = selected.includes(option);
            return <label key={option} className="rm-choice-option">
              <input type="checkbox" value={option} checked={isChecked}
                disabled={action.pending || (!isChecked && atLimit)}
                aria-invalid={index === 0 ? groupProps['aria-invalid'] : undefined}
                aria-describedby={groupProps['aria-describedby']}
                onChange={event => toggleMultiChoice(question, option, event.target.checked)}/>
              <span>{option}</span>
            </label>;
          })}
        </div>}
      </FieldGroup>;
    }
    const currentScore = typeof visibleAnswers[question.id] === 'number' ? visibleAnswers[question.id] as number : undefined;
    const scores = Array.from({ length: question.max - question.min + 1 }, (_, index) => question.min + index);
    return <FieldGroup key={question.id} label={question.label} hint={hint} error={fieldError}>
      {groupProps => <div className="rm-rating-block">
        <span className="rm-rating-caption">Rate: {question.min}–{question.max}</span>
        <div className="rm-rating-scale">
          {scores.map((score, index) => <label key={score} className="rm-rating-option">
            <input type="radio" name={groupProps.id} value={score} checked={currentScore === score}
              required={question.required} disabled={action.pending}
              aria-invalid={index === 0 ? groupProps['aria-invalid'] : undefined}
              aria-describedby={groupProps['aria-describedby']}
              onChange={() => change(question.id, score)}/>
            <span>{score}</span>
          </label>)}
        </div>
      </div>}
    </FieldGroup>;
  }

  return <form className="rm-form rm-intake-wizard" noValidate onSubmit={event => {
    event.preventDefault();
    if (page) {
      if (page.questions.some(question => questionError(question, true))) {
        setValidate(value => value + 1);
        focusValidation(event.currentTarget);
        return;
      }
      action.setError(undefined);
      goToStep(step + 1);
      return;
    }
    if (consentVersion !== current.version) {
      setValidate(value => value + 1);
      focusValidation(event.currentTarget);
      return;
    }
    const submittedAnswers = Object.fromEntries(Object.entries(visibleAnswers).filter(([, value]) =>
      typeof value === 'boolean' || typeof value === 'number' ||
      (Array.isArray(value) ? value.length > 0 : value.trim() !== '')));
    void action.perform(async signal => {
      const result = await api<IntakeReceipt>('/api/public/intake', {
        method: 'POST', signal, audience: client.status === 'ready' ? 'client' : undefined,
        body: { serviceId: current.serviceId, formVersion: current.version, consent: consentVersion === current.version, answers: submittedAnswers }
      });
      const accepted = { ...result, serviceId, receiptToken: client.status === 'ready' ? undefined : result.receiptToken };
      receipts.accept(accepted);
      setClosingCopy(current.closing);
      setReceipt(accepted);
      onAccepted?.(accepted);
      setAnswers({});
      setConsentVersion(undefined);
    }, { event, onError(error) {
      const invalid = pages.findIndex(item => item.questions.some(question => issue(error, 'answers.' + question.id)));
      if (invalid >= 0) goToStep(invalid);
      if (!issue(error, 'formVersion')) return;
      setStep(0);
      setAnswers(visibleAnswers);
      setConsentVersion(undefined);
      action.setError(undefined);
      refresh(value => value + 1);
    } });
  }}>
    {revision > 0 && <Notice>The form has been updated or reloaded. Review the questions and confirm consent again.</Notice>}
    <div className="rm-step-head" ref={stepHeading} tabIndex={-1}>
      <div className="rm-row">
        <strong>{current.title ?? 'Intake'}</strong>
        <span>Step {step + 1} of {pages.length + 1}</span>
      </div>
      <progress aria-label="Intake progress" value={step + 1} max={pages.length + 1}/>
      {step === 0 && current.subtitle && <p className="rm-muted">{current.subtitle}</p>}
    </div>
    {step === 0 && current.welcome && <details className="rm-intake-welcome">
      <summary>{current.welcome.heading}</summary>
      <p>{current.welcome.body}</p>
    </details>}
    {toast && <IntakeToast key={step + ':' + validate + ':' + toast} message={toast}/>}
    {page ? <section key={step} className="rm-intake-section">
      {section && <div className="rm-intake-section-head">
        <h3>{section.title}</h3>
        {section.description && <p className="rm-muted">{section.description}</p>}
        {(section.scaleTitle || section.scale?.length) && <div className="rm-intake-scale-legend">
          {section.scaleTitle && <strong>{section.scaleTitle}</strong>}
          {section.scale?.map(line => <p key={line}>{line}</p>)}
        </div>}
      </div>}
      <div className="rm-stack">{page.questions.map(renderQuestion)}</div>
    </section> : <>
      {current.disclaimer && <section className="rm-intake-disclaimer" aria-label={current.disclaimer.heading}>
        <h3>{current.disclaimer.heading}</h3>
        {current.disclaimer.paragraphs.map((paragraph, idx) => <p key={idx}>{paragraph}</p>)}
      </section>}
      <Field label={current.consent} error={consentError}>
        {props => <input {...props} type="checkbox" required disabled={action.pending} checked={consentVersion === current.version}
          onChange={event => setConsentVersion(event.target.checked ? current.version : undefined)}/>}
      </Field>
      {current.closing?.length ? <div className="rm-intake-closing">{current.closing.map((line, idx) =>
        <p key={idx} className={idx === current.closing!.length - 1 ? 'rm-intake-brand-line' : undefined}>{line}</p>)}</div> : null}
    </>}
    <div className="rm-actions">
      {step > 0 && <Action tone="secondary" disabled={action.pending} onClick={() => {
        action.setError(undefined);
        goToStep(step - 1);
      }}>Back</Action>}
      <Action type="submit" disabled={action.pending}>
        {page ? 'Continue' : action.pending ? 'Submitting…' : 'Submit intake'}
      </Action>
    </div>
  </form>;
}

const sessionPrices = new Map<string, number>([
  ...[...offerings.clarity.priceRows, ...offerings.progress.priceRows].map(row =>
    [row.offerId, Number(row.price.replace(/\D/g, '')) * 100] as const),
  ...Object.values(offerings.selfDiscovery.formatChoice.offers).map(offer =>
    [offer.offerId, Number(offerings.selfDiscovery.amount.replace(/\D/g, '')) * 100] as const)
]);

export function ServiceCatalogue() {
  const navigation = useNavigation();
  const [revision, refresh] = useState(0);
  const result = useResource(async signal => {
    return api<Service[]>('/api/public/services', { signal });
  }, 'services', revision);
  if (result.loading) return <Notice>Loading services…</Notice>;
  if (!result.data) return <><RequestError error={result.error}/><Action tone="secondary" onClick={() => refresh(value => value + 1)}>Try again</Action></>;
  if (!result.data.length) return <Notice>There are no services available.</Notice>;
  const standard = result.data.length === sessionPrices.size && result.data.every(service =>
    sessionPrices.get(service.id) === service.amountMinor && service.durationMinutes === 45 &&
    service.schedulingEligible && navigation.available(paths.book(service.id)));
  if (standard) {
    return <div className="rm-home">
      <SessionOfferings/>
    </div>;
  }
  return <div className="rm-service-grid">{result.data.map(service => {
    const booking = paths.book(service.id);
    const bookable = service.schedulingEligible && navigation.available(booking);
    const duration = [service.sessionCount && service.sessionCount + (service.sessionCount === 1 ? ' session' : ' sessions'),
      service.durationMinutes && service.durationMinutes + ' minutes', service.programmeWeeks && service.programmeWeeks + ' weeks'].filter(Boolean).join(' · ');
    return <Panel key={service.id} title={service.name}>
      <div className="rm-service-price">{money(service.amountMinor)}{service.priceBasis && <span> / {service.priceBasis}</span>}</div>
      {duration && <p className="rm-muted">{duration}</p>}
      {service.description && <p>{service.description}</p>}
      {!service.schedulingEligible && <p className="rm-muted">Booking terms are pending.</p>}
      <div className="rm-actions">
        {bookable && <ActionLink href={booking}>View booking times</ActionLink>}
        {!bookable && <ActionLink href={paths.enquiry} tone="secondary">Enquire</ActionLink>}
      </div>
    </Panel>;
  })}</div>;
}

export function ServicesPage() {
  return <div className="rm-services-page">
    <h1 className="rm-visually-hidden">Services</h1>
    <ServiceCatalogue/>
  </div>;
}
