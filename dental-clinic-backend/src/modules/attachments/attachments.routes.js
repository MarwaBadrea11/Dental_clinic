import { authenticate }        from '../../middleware/authenticate.js';
import { authorize }           from '../../middleware/authorize.js';
import { attachClinicContext } from '../../middleware/clinicContext.js';
import {
  listAttachmentsHandler,
  uploadAttachmentHandler,
  deleteAttachmentHandler,
  downloadAttachmentHandler,
} from './attachments.controller.js';

/**
 * Registers attachments routes under the prefix /api/v1/patients.
 * Final URLs:
 *   GET    /api/v1/patients/:id/attachments
 *   POST   /api/v1/patients/:id/attachments           (multipart/form-data)
 *   GET    /api/v1/patients/:id/attachments/:attachmentId/download
 *   DELETE /api/v1/patients/:id/attachments/:attachmentId
 *
 * TX-12: attachClinicContext added to every route for clinic isolation.
 *
 * @param {import('fastify').FastifyInstance} fastify
 */
export async function attachmentsRoutes(fastify) {
  // TX-12: attachClinicContext ensures request.clinicId is always set
  const read  = [authenticate, attachClinicContext, authorize('attachments:read')];
  const write = [authenticate, attachClinicContext, authorize('attachments:*')];

  // GET  /api/v1/patients/:id/attachments
  fastify.get('/:id/attachments', { preHandler: read }, listAttachmentsHandler);

  // POST /api/v1/patients/:id/attachments  (multipart/form-data)
  fastify.post('/:id/attachments', { preHandler: write }, uploadAttachmentHandler);

  // GET  /api/v1/patients/:id/attachments/:attachmentId/download
  fastify.get('/:id/attachments/:attachmentId/download', { preHandler: read }, downloadAttachmentHandler);

  // DELETE /api/v1/patients/:id/attachments/:attachmentId
  fastify.delete('/:id/attachments/:attachmentId', { preHandler: write }, deleteAttachmentHandler);
}
