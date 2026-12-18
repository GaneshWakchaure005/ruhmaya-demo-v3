import type { ProgrammeId } from './catalogue.js';
import type { IntakeForm } from './submissions.js';

export const DEFAULT_INTAKE_CONSENT =
  'I consent to RUHMAYA storing my intake responses for session preparation.';

/** Build the RUHMAYA Client Onboarding Form matching the reference PDF specification. */
export function createRuhmayaIntakeForm(serviceId: ProgrammeId, consent = DEFAULT_INTAKE_CONSENT): IntakeForm {
  return {
    serviceId,
    version: 'v3',
    title: 'Client Onboarding Form',
    subtitle: 'Your first step towards understanding yourself better.',
    welcome: {
      heading: 'Welcome to RUHMAYA',
      body: 'This form will help us understand your current concerns, emotional well-being, and the areas of life where you would like support. Your responses will help us make our sessions more meaningful and focused.'
    },
    sections: [
      { id: 'about_you', title: 'SECTION 1 – ABOUT YOU' },
      { id: 'understanding_you', title: 'SECTION 2 – UNDERSTANDING YOU' },
      { id: 'your_expectations', title: 'SECTION 3 – YOUR EXPECTATIONS' },
      {
        id: 'personal_self_assessment',
        title: 'SECTION 4 – PERSONAL SELF-ASSESSMENT',
        description: 'Rate yourself honestly in each of the following areas based on how you feel today.',
        scaleTitle: 'Rating Scale:',
        scale: [
          '1 = Needs significant improvement',
          '10 = I feel very good and balanced in this area.'
        ]
      }
    ],
    consent,
    disclaimer: {
      heading: 'DISCLAIMER',
      paragraphs: [
        'The information shared in this form will be kept confidential and used only to support your personal development sessions.',
        'RUHMAYA offers emotional wellness and personal growth support. These sessions are not a substitute for professional medical or mental health diagnosis or treatment.'
      ]
    },
    closing: [
      'Thank you for taking this first step towards yourself.',
      'RUHMAYA – Come Back to Yourself.'
    ],
    questions: [
      {
        id: 'full_name',
        sectionId: 'about_you',
        label: '1. Full Name',
        type: 'short_text',
        required: true,
        maxLength: 200,
        placeholder: 'Short answer'
      },
      {
        id: 'age',
        sectionId: 'about_you',
        label: '2. Age',
        type: 'choice',
        required: true,
        options: ['Below 25', '25–35', '36–45', '46–55', 'Above 55']
      },
      {
        id: 'occupation',
        sectionId: 'about_you',
        label: '3. Occupation',
        type: 'choice',
        required: true,
        options: ['Homemaker', 'Working Professional', 'Business Owner / Entrepreneur', 'Student', 'Other']
      },
      {
        id: 'contact',
        sectionId: 'about_you',
        label: '4. Contact Number / Email',
        type: 'short_text',
        required: true,
        maxLength: 254,
        placeholder: 'Short answer'
      },
      {
        id: 'brings_you',
        sectionId: 'understanding_you',
        label: '5. What brings you to RUHMAYA?',
        description: 'Select all that apply.',
        type: 'multi_choice',
        required: true,
        options: [
          'Stress or anxiety',
          'Lack of confidence or self-worth',
          'Emotional overwhelm',
          'Relationship or family concerns',
          'Feeling lost or disconnected from myself',
          'Lack of motivation or clarity',
          'Personal growth and self-discovery',
          'Other'
        ]
      },
      {
        id: 'concerns_duration',
        sectionId: 'understanding_you',
        label: '6. How long have you been experiencing these concerns?',
        type: 'choice',
        required: true,
        options: [
          'Recently',
          'A few months',
          '6 months to 1 year',
          'More than a year',
          'For several years'
        ]
      },
      {
        id: 'frequent_emotions',
        sectionId: 'understanding_you',
        label: '7. Which emotions do you experience most often?',
        description: 'Select up to three.',
        type: 'multi_choice',
        required: true,
        maxSelections: 3,
        options: [
          'Anxiety or fear',
          'Anger or frustration',
          'Sadness or loneliness',
          'Guilt or insecurity',
          'Overthinking or confusion',
          'Feeling overwhelmed',
          'Lack of motivation',
          'I generally feel emotionally balanced'
        ]
      },
      {
        id: 'areas_to_improve',
        sectionId: 'understanding_you',
        label: '8. Which areas of your life would you like to improve?',
        description: 'Select all that apply.',
        type: 'multi_choice',
        required: true,
        options: [
          'Self-love and self-worth',
          'Confidence and self-expression',
          'Emotional well-being',
          'Relationships and boundaries',
          'Family life',
          'Career and personal growth',
          'Health and lifestyle',
          'Habits and discipline'
        ]
      },
      {
        id: 'session_goals',
        sectionId: 'your_expectations',
        label: '9. What would you most like to achieve through these sessions?',
        description: 'Select up to three.',
        type: 'multi_choice',
        required: true,
        maxSelections: 3,
        options: [
          'Better emotional balance',
          'Improved confidence',
          'Greater self-awareness',
          'Better relationships',
          'Overcoming limiting beliefs',
          'Clarity and direction in life',
          'Better control over my thoughts and reactions',
          'A stronger connection with myself'
        ]
      },
      {
        id: 'barriers',
        sectionId: 'your_expectations',
        label: '10. What do you feel is stopping you from achieving this change in your life?',
        description: 'Select up to three.',
        type: 'multi_choice',
        required: true,
        maxSelections: 3,
        options: [
          'Constant stress or overthinking',
          'Fear of failure or judgement',
          'Lack of confidence or self belief',
          'Past experiences or emotional hurt',
          'Difficulty managing emotions and reactions',
          'Lack of clarity or direction',
          'Lack of time for myself',
          'I am not sure yet'
        ]
      },
      {
        id: 'desired_change',
        sectionId: 'your_expectations',
        label: '11. In a few words, what is one change you would love to see in yourself?',
        type: 'text',
        required: true,
        maxLength: 2000,
        placeholder: 'Short paragraph answer'
      },
      {
        id: 'additional_notes',
        sectionId: 'your_expectations',
        label: '12. Is there anything else you would like me to know before our first session?',
        type: 'text',
        required: false,
        maxLength: 2000,
        placeholder: 'Optional – Short paragraph answer'
      },
      {
        id: 'rating_emotional_wellbeing',
        sectionId: 'personal_self_assessment',
        label: '13. Emotional Well-being',
        description: 'How emotionally balanced and peaceful do you feel?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_self_confidence',
        sectionId: 'personal_self_assessment',
        label: '14. Self-Confidence',
        description: 'How confident do you feel about yourself and your abilities?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_self_worth',
        sectionId: 'personal_self_assessment',
        label: '15. Self-Worth & Self-Love',
        description: 'How much do you value, accept, and appreciate yourself?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_relationships',
        sectionId: 'personal_self_assessment',
        label: '16. Relationships & Boundaries',
        description: 'How satisfied are you with your relationships and your ability to maintain healthy boundaries?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_mental_clarity',
        sectionId: 'personal_self_assessment',
        label: '17. Mental Clarity',
        description: 'How well are you able to manage overthinking and make decisions?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_physical_lifestyle',
        sectionId: 'personal_self_assessment',
        label: '18. Physical Well-being & Lifestyle',
        description: 'How satisfied are you with your health, daily routine, and lifestyle?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_personal_growth',
        sectionId: 'personal_self_assessment',
        label: '19. Personal Growth & Life Purpose',
        description: 'How clear are you about your goals, direction, and purpose in life?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      },
      {
        id: 'rating_habits_discipline',
        sectionId: 'personal_self_assessment',
        label: '20. Habits & Self-Discipline',
        description: 'How consistent are you with your routines, habits, and commitments to yourself?',
        type: 'rating',
        required: true,
        min: 1,
        max: 10
      }
    ]
  };
}
