const { z } = require('zod');

const selectionSchema = z.object({
  courseId: z.string().uuid(),
  sectionId: z.string().uuid().nullable().optional(),
});

const registrationDraftSchema = z
  .object({
    courseIds: z.array(z.string().uuid()).optional(),
    selections: z.array(selectionSchema).optional(),
  })
  .refine(
    (value) => (value.selections?.length ?? 0) > 0 || (value.courseIds?.length ?? 0) > 0,
    { message: 'Select at least one course', path: ['courseIds'] }
  );

const submitRegistrationSchema = z.object({
  registrationId: z.string().uuid(),
});

module.exports = {
  registrationDraftSchema,
  submitRegistrationSchema,
};
