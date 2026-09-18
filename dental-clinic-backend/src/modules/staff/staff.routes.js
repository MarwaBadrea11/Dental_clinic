import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { attachClinicContext } from '../../middleware/clinicContext.js';
import {
  listStaffHandler,
  getStaffMemberHandler,
  createStaffMemberHandler,
  updateStaffMemberHandler,
  deleteStaffMemberHandler,
  listAttendanceHandler,
  logAttendanceHandler,
  updateAttendanceHandler,
  deleteAttendanceHandler,
  listSalaryRecordsHandler,
  createSalaryRecordHandler,
  updateSalaryRecordHandler,
  deleteSalaryRecordHandler,
  getMonthlySummaryHandler,
  getDashboardStatsHandler,
} from './staff.controller.js';

export async function staffRoutes(fastify) {
  // TX-08: All routes require clinic context for isolation.
  // attachClinicContext reads clinic_id from the JWT and attaches it to
  // request.clinicId — the repository layer uses it as a WHERE filter.
  const readAuth  = [authenticate, attachClinicContext, authorize('staff:read')];
  const writeAuth = [authenticate, attachClinicContext, authorize('staff:*')];

  // 1. Attendance routes (static paths first to avoid :id capture)
  fastify.get('/attendance',        { preHandler: readAuth  }, listAttendanceHandler);
  fastify.post('/attendance',       { preHandler: writeAuth }, logAttendanceHandler);
  fastify.put('/attendance/:id',    { preHandler: writeAuth }, updateAttendanceHandler);
  fastify.delete('/attendance/:id', { preHandler: writeAuth }, deleteAttendanceHandler);

  // 2. Salary routes (static paths first)
  fastify.get('/salary',                      { preHandler: readAuth  }, listSalaryRecordsHandler);
  fastify.post('/salary',                     { preHandler: writeAuth }, createSalaryRecordHandler);
  fastify.put('/salary/:id',                  { preHandler: writeAuth }, updateSalaryRecordHandler);
  fastify.delete('/salary/:id',               { preHandler: writeAuth }, deleteSalaryRecordHandler);
  fastify.get('/salary/summary/:year/:month', { preHandler: readAuth  }, getMonthlySummaryHandler);

  // 3. Dashboard stats
  fastify.get('/dashboard-stats', { preHandler: readAuth }, getDashboardStatsHandler);

  // 4. Staff CRUD (dynamic :id routes last to avoid capturing static segments above)
  fastify.get('/',       { preHandler: readAuth  }, listStaffHandler);
  fastify.get('/:id',    { preHandler: readAuth  }, getStaffMemberHandler);
  fastify.post('/',      { preHandler: writeAuth }, createStaffMemberHandler);
  fastify.put('/:id',    { preHandler: writeAuth }, updateStaffMemberHandler);
  fastify.delete('/:id', { preHandler: writeAuth }, deleteStaffMemberHandler);
}
