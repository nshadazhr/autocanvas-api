import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ScriptService } from './script.service.js';

@Controller('script')
export class ScriptController {
	constructor(private readonly scriptService: ScriptService) {}

	@UseGuards(AuthGuard)
	@Post('outline/generate')
	generateOutline(@Req() req: { user: { id: number } }, @Body() body: { title: string; language: string }) {
		return this.scriptService.generateOutline(body.title, body.language, req.user.id);
	}
}
