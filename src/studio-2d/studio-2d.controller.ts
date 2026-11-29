import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	ParseIntPipe,
	Patch,
	Post,
	Put,
	Request,
	UseGuards
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { CreateProjectDto, RenameProjectDto, SaveProjectDto } from './dto/project.dto.js';
import { Studio2dEnabledGuard } from './studio-2d-enabled.guard.js';
import { Studio2dService } from './studio-2d.service.js';

type Req = { user: { id: number } };

/** The signed-in user's own 2D Studio projects. */
@Controller('studio-2d/projects')
@UseGuards(AuthGuard, Studio2dEnabledGuard)
export class Studio2dController {
	constructor(private readonly projects: Studio2dService) {}

	@Get()
	@Header('Cache-Control', 'private, no-store')
	list(@Request() req: Req) {
		return this.projects.list(req.user.id);
	}

	@Post()
	@Header('Cache-Control', 'private, no-store')
	create(@Request() req: Req, @Body() dto: CreateProjectDto) {
		return this.projects.create(req.user.id, dto);
	}

	@Get(':id')
	@Header('Cache-Control', 'private, no-store')
	get(@Request() req: Req, @Param('id', ParseIntPipe) id: number) {
		return this.projects.get(req.user.id, id);
	}

	@Put(':id')
	@Header('Cache-Control', 'private, no-store')
	save(@Request() req: Req, @Param('id', ParseIntPipe) id: number, @Body() dto: SaveProjectDto) {
		return this.projects.save(req.user.id, id, dto);
	}

	@Patch(':id')
	@Header('Cache-Control', 'private, no-store')
	rename(@Request() req: Req, @Param('id', ParseIntPipe) id: number, @Body() dto: RenameProjectDto) {
		return this.projects.rename(req.user.id, id, dto.name);
	}

	@Delete(':id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Request() req: Req, @Param('id', ParseIntPipe) id: number) {
		return this.projects.remove(req.user.id, id);
	}
}
