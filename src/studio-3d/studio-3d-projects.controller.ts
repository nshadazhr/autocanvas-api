import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Put,
	Request,
	UseGuards
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { Studio3dEnabledGuard } from './studio-3d-enabled.guard.js';
import { CreateProjectDto, RenameProjectDto, SaveProjectDto } from './dto/project.dto.js';
import { Studio3dProjectsService } from './studio-3d-projects.service.js';

type Req = { user: { id: number } };

/** The signed-in user's own 3D studio projects. */
@Controller('studio-3d/projects')
@UseGuards(AuthGuard, Studio3dEnabledGuard)
export class Studio3dProjectsController {
	constructor(private readonly projects: Studio3dProjectsService) {}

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
	get(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.projects.get(req.user.id, id);
	}

	@Put(':id')
	@Header('Cache-Control', 'private, no-store')
	save(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveProjectDto) {
		return this.projects.save(req.user.id, id, dto);
	}

	@Patch(':id')
	@Header('Cache-Control', 'private, no-store')
	rename(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RenameProjectDto) {
		return this.projects.rename(req.user.id, id, dto.name);
	}

	@Delete(':id')
	@Header('Cache-Control', 'private, no-store')
	remove(@Request() req: Req, @Param('id', ParseUUIDPipe) id: string) {
		return this.projects.remove(req.user.id, id);
	}
}
