import { Body, Controller, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthOriginGuard } from '../auth/services/auth-origin.guard.js';
import { AdminAuthGuard } from '../auth/auth.guard.js';
import { SuperAdminGuard } from '../auth/services/superadmin.guard.js';
import { FinanceService } from '../finance/finance.service.js';
@Controller('admin/finance')
@UseGuards(AuthOriginGuard, AdminAuthGuard, SuperAdminGuard)
export class AdminFinanceController {
	constructor(private readonly finance: FinanceService) {}
	@Get('metadata') @Header('Cache-Control', 'private, no-store') metadata() {
		return this.finance.metadata();
	}
	@Get('overview') @Header('Cache-Control', 'private, no-store') overview(@Query() query: Record<string, unknown>) {
		return this.finance.overview(query);
	}
	@Get('model-costs') @Header('Cache-Control', 'private, no-store') modelCosts(@Query() query: Record<string, unknown>) {
		return this.finance.modelCosts(query);
	}
	@Get('rates') @Header('Cache-Control', 'private, no-store') rates() {
		return this.finance.rates();
	}
	@Post('rates') rate(@Req() req: { user: { id: number } }, @Body() body: unknown) {
		return this.finance.createRate(req.user.id, body);
	}
	@Post('expenses') expense(@Req() req: { user: { id: number } }, @Body() body: unknown) {
		return this.finance.createExpense(req.user.id, body);
	}
	@Post('statements') statement(@Req() req: { user: { id: number } }, @Body() body: unknown) {
		return this.finance.createExpense(req.user.id, body, true);
	}
	@Post('review') review(@Req() req: { user: { id: number } }, @Body() body: unknown) {
		return this.finance.review(req.user.id, body);
	}
	@Post('proposal') proposal(@Body() body: unknown) {
		return this.finance.proposal(body);
	}
	@Patch('usage/:id') usage(@Req() req: { user: { id: number } }, @Param('id') id: string, @Body() body: unknown) {
		return this.finance.reconcile(req.user.id, id, body);
	}
	@Patch('payments/:id') payment(
		@Req() req: { user: { id: number } },
		@Param('id') id: string,
		@Body() body: unknown
	) {
		return this.finance.reconcile(req.user.id, id, body, true);
	}
	@Get(':kind') @Header('Cache-Control', 'private, no-store') list(
		@Param('kind') kind: string,
		@Query() query: Record<string, unknown>
	) {
		return this.finance.list(kind, query);
	}
}
