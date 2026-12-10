import { MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT } from '../common/constants';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import {
  EmployeeRole,
  Employment,
  EmploymentStatus,
  EmploymentTier,
  User,
} from '../entities';
import { BCRYPT_SALT_ROUNDS, TOMBSTONE_NAME } from '../common/constants';
import { ShopContextService } from '../shops/shop-context.service';
import { requireShop } from '../common/shop-scope';
import type { ActorContext } from '../common/types/actor-context';
import { CreateEmploymentDto } from './dto/create-employment.dto';
import { CreateMiniEmployeeDto } from './dto/create-mini-employee.dto';
import { EmploymentFilterDto, EmploymentRoleFilter } from './dto/employment-filter.dto';
import { SetSalaryDto } from './dto/set-salary.dto';
import { SetPayrollActiveDto } from './dto/set-payroll-active.dto';
import { SetExpenseAllowanceDto } from './dto/set-expense-allowance.dto';
import { SetCommissionDto } from './dto/set-commission.dto';
import { CreateExternalEmployeeDto } from './dto/create-external-employee.dto';
import { UpdateEmployeeProfileDto } from './dto/update-employee-profile.dto';
import { CustodyService } from '../custody/custody.service';

const OPEN_STATUSES: EmploymentStatus[] = [
  EmploymentStatus.PENDING,
  EmploymentStatus.ACTIVE,
  EmploymentStatus.TERMINATION_REQUESTED,
];

export interface CreateMiniEmployeeResult {
  employment: Employment;
  employee: { id: string; username: string; name: string };
  pairingCode: string;
}

export interface CreateExternalEmployeeResult {
  employment: Employment;
  employee: { id: string; username: string; name: string };
}

@Injectable()
export class EmploymentsService {
  constructor(
    @InjectRepository(Employment)
    private readonly employmentRepo: Repository<Employment>,
    @InjectRepository(EmployeeRole)
    private readonly employeeRoleRepo: Repository<EmployeeRole>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly shopContext: ShopContextService,
    private readonly custody: CustodyService,
  ) {}

  /**
   * Which branch a new employment belongs to.
   *
   * An explicit `shopId` is validated against the caller's own organization —
   * hiring into another business's branch would be a tenancy leak, and a
   * mismatch is a 404 rather than a 403 so the id is never confirmed.
   */
  private async hireScope(
    ctx: ActorContext,
    shopId?: string | null,
  ): Promise<{ orgId: string; shopId: string }> {
    if (!shopId) return { orgId: ctx.orgId, shopId: requireShop(ctx) };

    const shop = await this.shopContext.findInOrg(shopId, ctx.orgId);
    if (!shop) throw new NotFoundException('Branch not found');
    if (shop.archivedAt) {
      throw new ConflictException('This branch is closed — reopen it to hire into it');
    }
    return { orgId: ctx.orgId, shopId: shop.id };
  }

  // ─── Employer: create a hire request for an existing user ────────────────

  async create(ctx: ActorContext, dto: CreateEmploymentDto): Promise<Employment> {
    const employerId = ctx.effectiveOwnerId;
    const employee = await this.resolveEmployee(dto);

    if (employee.id === employerId) {
      throw new BadRequestException('You cannot hire yourself');
    }
    if (employee.isMiniEmployee) {
      throw new BadRequestException('That account is a mini employee — use the mini-employee flow');
    }

    await this.assertNoOpenEmployment(employee.id);

    const employment = this.employmentRepo.create({
      employerId,
      // An employee is hired into a branch, and `JwtAuthGuard` binds them to it
      // on every request (§3.11.1). Defaults to the branch doing the hiring;
      // `dto.shopId` lets an owner hire straight into another one.
      ...(await this.hireScope(ctx, dto.shopId)),
      employeeId: employee.id,
      tier: dto.tier,
      ...(dto.tier === EmploymentTier.SALES_ONLY ? { expenseAllowancePct: MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT } : {}),
      status: EmploymentStatus.PENDING,
    });
    return this.employmentRepo.save(employment);
  }

  // ─── Employer: create a mini employee + active employment in one step ────

  async createMiniEmployee(
    ctx: ActorContext,
    dto: CreateMiniEmployeeDto,
  ): Promise<CreateMiniEmployeeResult> {
    if (dto.phone) {
      const phoneTaken = await this.userRepo.findOne({ where: { phone: dto.phone } });
      if (phoneTaken) throw new ConflictException('Phone already registered');
    }

    const employerId = ctx.effectiveOwnerId;
    const username = await this.generateUniqueUsername(dto.name);
    const pairingCode = generatePairingCode();
    const passwordHash = await bcrypt.hash(pairingCode, BCRYPT_SALT_ROUNDS);

    const user = this.userRepo.create({
      username,
      email: null,
      phone: dto.phone ?? null,
      passwordHash,
      name: dto.name,
      isMiniEmployee: true,
    });
    const savedUser = await this.userRepo.save(user);
    // Every user gets an organization, including one they will never trade in:
    // if this employment is later terminated they become an OWNER with no
    // employment, and an account with no organization cannot even read its own
    // salary or resign. See ShopContextService.ensureForUser.
    await this.shopContext.ensureForUser(savedUser.id, savedUser.name ?? savedUser.username);

    // Created PENDING: the mini pairs on the mobile app with the code below, then
    // accepts the invite there (→ ACTIVE). Only then do they operate on their own
    // books. Mirrors the full-employee handshake, but stays mobile-only.
    const employment = this.employmentRepo.create({
      employerId,
      // An employee is hired into a branch, and `JwtAuthGuard` binds them to it
      // on every request (§3.11.1). Defaults to the branch doing the hiring;
      // `dto.shopId` lets an owner hire straight into another one.
      ...(await this.hireScope(ctx, dto.shopId)),
      employeeId: savedUser.id,
      tier: EmploymentTier.SALES_ONLY,
      expenseAllowancePct: MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT,
      status: EmploymentStatus.PENDING,
    });
    const savedEmployment = await this.employmentRepo.save(employment);

    return {
      employment: savedEmployment,
      employee: { id: savedUser.id, username: savedUser.username, name: dto.name },
      pairingCode,
    };
  }

  // ─── Employer: create an external employee (payroll-only, no login) ──────

  async createExternalEmployee(
    ctx: ActorContext,
    dto: CreateExternalEmployeeDto,
  ): Promise<CreateExternalEmployeeResult> {
    const employerId = ctx.effectiveOwnerId;
    const username = await this.generateUniqueUsername(dto.name);

    // External employees can't log in. We still need a password_hash for the
    // NOT NULL column — set it to a random unguessable value that's never shared.
    const passwordHash = await bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_SALT_ROUNDS);

    const user = this.userRepo.create({
      username,
      email: null,
      phone: null,
      passwordHash,
      name: dto.name,
      dateOfBirth: dto.dateOfBirth ?? null,
      role: dto.role ?? null,
      isMiniEmployee: false,
      isExternalEmployee: true,
    });
    const savedUser = await this.userRepo.save(user);
    // Same totality rule as the mini path above.
    await this.shopContext.ensureForUser(savedUser.id, savedUser.name ?? savedUser.username);

    const employment = this.employmentRepo.create({
      employerId,
      // An employee is hired into a branch, and `JwtAuthGuard` binds them to it
      // on every request (§3.11.1). Defaults to the branch doing the hiring;
      // `dto.shopId` lets an owner hire straight into another one.
      ...(await this.hireScope(ctx, dto.shopId)),
      employeeId: savedUser.id,
      tier: EmploymentTier.SALES_ONLY,
      expenseAllowancePct: MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT,
      status: EmploymentStatus.ACTIVE,
      acceptedAt: new Date(),
      monthlyPay: dto.monthlyPay !== undefined ? dto.monthlyPay.toFixed(4) : null,
      payrollActive: true,
    });
    const savedEmployment = await this.employmentRepo.save(employment);

    return {
      employment: savedEmployment,
      employee: { id: savedUser.id, username: savedUser.username, name: dto.name },
    };
  }

  // ─── Employer: remove an external employee (one-step termination) ───────

  async removeExternalEmployee(employerId: string, employmentId: string): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      where: { id: employmentId },
      relations: { employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId !== employerId) {
      throw new ForbiddenException('Only the employer can remove this employee');
    }
    if (!employment.employee?.isExternalEmployee) {
      throw new BadRequestException('This endpoint is for external employees only — use the termination flow for internal employees');
    }
    if (employment.status === EmploymentStatus.TERMINATED) {
      throw new BadRequestException('Employee is already removed');
    }
    employment.status = EmploymentStatus.TERMINATED;
    employment.terminatedAt = new Date();
    employment.payrollActive = false;
    return this.employmentRepo.save(employment);
  }

  /**
   * Remove a mini-employee profile and anonymise the person behind it
   * (MULTI_SHOP_PLAN.md §3.13.6).
   *
   * A mini cannot delete their own account — `requestDeletion` refuses employee
   * profiles, because the employer owns the relationship. That left a real
   * person's phone number sitting in a row nobody could remove. This is the
   * employer-side equivalent of the external-employee path, with the same
   * settlement preconditions an employee would face: stock first, then exit.
   *
   * The user row survives, anonymised. Every sale they recorded keeps its
   * `actor_id`, every handover keeps its lines — attribution is permanent,
   * access is current.
   */
  async removeMiniEmployee(employerId: string, employmentId: string): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      where: { id: employmentId },
      relations: { employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId !== employerId) {
      throw new ForbiddenException('Only the employer can remove this employee');
    }
    if (!employment.employee?.isMiniEmployee) {
      throw new BadRequestException(
        'This endpoint is for mini employees only — use the termination flow for internal employees',
      );
    }

    const miniId = employment.employeeId;
    await this.assertMiniSettled(miniId);

    return this.employmentRepo.manager.transaction(async (manager) => {
      if (employment.status !== EmploymentStatus.TERMINATED) {
        employment.status = EmploymentStatus.TERMINATED;
        employment.terminatedAt = new Date();
        employment.payrollActive = false;
        await manager.save(Employment, employment);
      }

      // Same anonymisation the account-purge sweep performs: keep the row so
      // transactional history stays intact for everyone else, drop the person.
      const shortId = miniId.slice(0, 8);
      await manager.update(User, { id: miniId }, {
        username: `deleted_user_${shortId}`,
        name: TOMBSTONE_NAME,
        email: null,
        phone: null,
        dateOfBirth: null,
        role: null,
        passwordHash: await bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_SALT_ROUNDS),
        anonymizedAt: new Date(),
      });

      return employment;
    });
  }

  /**
   * Move an employee to another branch (MULTI_SHOP_PLAN.md §3.11.3).
   *
   * A transfer, not a re-hire. Terminating and re-hiring would throw away
   * tenure, pay, commission, allowance, the assigned role and the payroll
   * history — and would lock them out in between — for what the merchant
   * experiences as "Amina moved to the new branch on Monday".
   *
   * Proposed by the employer, accepted by the employee. They keep working at
   * their current branch until they accept, so there is never a window where
   * they can do nothing.
   */
  async proposeTransfer(
    ctx: ActorContext,
    employmentId: string,
    shopId: string,
  ): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      where: { id: employmentId },
      relations: { employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId !== ctx.effectiveOwnerId) {
      throw new ForbiddenException('Only the employer can transfer this employee');
    }
    if (
      employment.status === EmploymentStatus.TERMINATED ||
      employment.status === EmploymentStatus.REJECTED
    ) {
      throw new BadRequestException('Cannot transfer a closed employment');
    }
    if (employment.shopId === shopId) {
      throw new BadRequestException('This employee already works at that branch');
    }

    const shop = await this.shopContext.findInOrg(shopId, ctx.orgId);
    if (!shop) throw new NotFoundException('Branch not found');
    if (shop.archivedAt) {
      throw new ConflictException('This branch is closed — reopen it to move anyone there');
    }

    await this.assertSettledForTransfer(employment.employeeId);

    employment.pendingShopId = shopId;
    return this.employmentRepo.save(employment);
  }

  /** The employee decides. Accepting is what actually moves them. */
  async respondToTransfer(
    employeeId: string,
    employmentId: string,
    accept: boolean,
  ): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({ where: { id: employmentId } });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employeeId !== employeeId) {
      throw new ForbiddenException('This transfer is not yours to answer');
    }
    if (!employment.pendingShopId) {
      throw new BadRequestException('No transfer is pending');
    }

    if (accept) {
      // Re-checked here, not only at propose: days pass in between, and a
      // handover opened since would leave stock straddling two branches.
      await this.assertSettledForTransfer(employment.employeeId);
      employment.shopId = employment.pendingShopId;
    }
    employment.pendingShopId = null;
    return this.employmentRepo.save(employment);
  }

  /**
   * Refuse a move while the employee still has business open at their current
   * branch — otherwise stock and cash straddle two branches and neither
   * reconciles. Same instinct as a mini only being able to reject a sale inside
   * their open cycle: settle first, then move.
   */
  private async assertSettledForTransfer(employeeId: string): Promise<void> {
    await this.assertMiniSettled(
      employeeId,
      'This employee is still holding stock — settle the handover before moving them',
      'This employee has a handover waiting for approval — finish it before moving them',
    );
  }

  /**
   * A mini must not straddle two states while cash or stock is still on their
   * hands — used before a branch transfer, a mini→full tier change, or
   * removing the mini outright. Messages are call-site-specific (the same two
   * checks read differently depending on what is about to happen to them).
   */
  private async assertMiniSettled(
    employeeId: string,
    holdingMessage = 'This employee is still holding stock — settle the handover first',
    pendingMessage = 'This employee has a pending handover — approve or reject it first',
  ): Promise<void> {
    const holding = await this.employmentRepo.manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "inventory_entries"
        WHERE "owner_id" = $1 AND "source" = 'CONSIGNED_IN' AND "quantity_remaining" > 0`,
      [employeeId],
    );
    if (Number(holding[0]?.n ?? 0) > 0) {
      throw new ConflictException(holdingMessage);
    }

    const pending = await this.employmentRepo.manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "mini_settlements"
        WHERE "mini_id" = $1 AND "status" = 'PENDING'`,
      [employeeId],
    );
    if (Number(pending[0]?.n ?? 0) > 0) {
      throw new ConflictException(pendingMessage);
    }
  }

  /**
   * Propose changing this employment's tier (mini ↔ full) — the employer
   * wearing-one-hat-or-the-other case: a manager stepping out to sell on the
   * road as a mini for a while, or a mini being promoted to run a branch.
   *
   * Same shape as a branch transfer: the employment keeps operating at its
   * current tier until the employee accepts, and is refused up front if the
   * move would strand goods — a full employee still holding an open custody
   * (they cannot become a mini while the branch's stock is in their name), or
   * a mini with unsettled stock or a pending handover.
   */
  async proposeTierChange(
    ctx: ActorContext,
    employmentId: string,
    tier: EmploymentTier,
  ): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      where: { id: employmentId },
      relations: { employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId !== ctx.effectiveOwnerId) {
      throw new ForbiddenException('Only the employer can change this employee\'s tier');
    }
    // Stricter than transfer's closed-status check: a tier change only makes
    // sense for someone actually operating right now — not a still-pending
    // invite they have not accepted yet, and not a relationship already mid
    // termination.
    if (employment.status !== EmploymentStatus.ACTIVE) {
      throw new BadRequestException('Only an active employee can have their tier changed');
    }
    if (employment.employee?.isExternalEmployee) {
      throw new BadRequestException('External employees do not use the app — there is nothing to confirm');
    }
    if (employment.tier === tier) {
      throw new BadRequestException('This employee is already that tier');
    }

    await this.assertTierChangeSettled(employment);

    employment.pendingTier = tier;
    return this.employmentRepo.save(employment);
  }

  /** The employee decides. Accepting is what actually changes their tier. */
  async respondToTierChange(
    employeeId: string,
    employmentId: string,
    accept: boolean,
  ): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({ where: { id: employmentId } });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employeeId !== employeeId) {
      throw new ForbiddenException('This tier change is not yours to answer');
    }
    if (!employment.pendingTier) {
      throw new BadRequestException('No tier change is pending');
    }

    if (accept) {
      // Re-checked here, not only at propose: time passes in between, and the
      // employment or its stock/handover state can have moved since.
      if (employment.status !== EmploymentStatus.ACTIVE) {
        throw new BadRequestException('Only an active employee can accept a tier change');
      }
      await this.assertTierChangeSettled(employment);
      employment.tier = employment.pendingTier;
      // The allowance means a different thing per tier (a mini: share of their
      // profit; a full employee: share of the day's sales), so a carried-over
      // number would be wrong — start from the new tier's default.
      employment.expenseAllowancePct =
        employment.tier === EmploymentTier.SALES_ONLY ? MINI_EXPENSE_ALLOWANCE_PCT_DEFAULT : '2.00';
    }
    employment.pendingTier = null;
    return this.employmentRepo.save(employment);
  }

  /**
   * A tier change — either direction — only runs on an employee who is
   * currently clear: nothing left to hand over. Both checks always run,
   * regardless of which way the change goes, rather than picking one based on
   * the current tier: a full employee never has a `mini_settlements` row and a
   * mini never holds a `StockCustody`, so the "wrong" check is always a no-op
   * for them — there is no direction-specific case to get wrong.
   */
  private async assertTierChangeSettled(employment: Employment): Promise<void> {
    await this.assertNoOpenCustody(employment);
    await this.assertMiniSettled(
      employment.employeeId,
      'This employee is still holding stock — settle the handover before changing their tier',
      'This employee has a handover waiting for approval — finish it before changing their tier',
    );
  }

  // ─── Employer: edit the employee's profile (name, dob, role) ─────────────

  async updateEmployeeProfile(
    employerId: string,
    employmentId: string,
    dto: UpdateEmployeeProfileDto,
  ): Promise<User> {
    const employment = await this.employmentRepo.findOne({
      where: { id: employmentId },
      relations: { employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId !== employerId) {
      throw new ForbiddenException('Only the employer can edit this profile');
    }
    const user = employment.employee;
    if (!user) throw new NotFoundException('Employee not found');

    if (dto.name !== undefined) user.name = dto.name;
    if (dto.dateOfBirth !== undefined) {
      user.dateOfBirth = dto.dateOfBirth === '' ? null : dto.dateOfBirth;
    }
    if (dto.role !== undefined) user.role = dto.role === '' ? null : dto.role;

    return this.userRepo.save(user);
  }

  // ─── List with filters ───────────────────────────────────────────────────

  /**
   * A full employee granted `handovers.approve` supervises their employer's mini
   * employees, so they need to see those employments without being party to
   * them. This is the only widening of the employer-or-employee rule, and it is
   * deliberately narrow: mini (SALES_ONLY) rows of that one employer, with pay
   * redacted by {@link redactForSupervisor}.
   */
  private supervisorScope(ctx: ActorContext): string | null {
    return ctx.tier === 'FULL_EMPLOYEE' && ctx.services.has('handovers.approve')
      ? ctx.effectiveOwnerId
      : null;
  }

  /**
   * Strip compensation from an employment the viewer is only supervising. They
   * need to know who the minis are, not what their colleagues are paid.
   */
  private redactForSupervisor(emp: Employment): Employment {
    return Object.assign(emp, { monthlyPay: null, commissionPct: null });
  }

  async list(
    userId: string,
    filter: EmploymentFilterDto,
    ctx?: ActorContext,
  ): Promise<Employment[]> {
    const qb = this.employmentRepo
      .createQueryBuilder('emp')
      .leftJoinAndSelect('emp.employer', 'employer')
      .leftJoinAndSelect('emp.employee', 'employee')
      .orderBy('emp.createdAt', 'DESC');

    if (filter.role === EmploymentRoleFilter.EMPLOYER) {
      qb.where('emp.employerId = :userId', { userId });
    } else if (filter.role === EmploymentRoleFilter.EMPLOYEE) {
      qb.where('emp.employeeId = :userId', { userId });
    } else {
      qb.where('emp.employerId = :userId OR emp.employeeId = :userId', { userId });
    }

    const supervisedOwnerId = ctx ? this.supervisorScope(ctx) : null;
    if (supervisedOwnerId) {
      qb.orWhere(
        '(emp.employerId = :supervisedOwnerId AND emp.tier = :miniTier)',
        { supervisedOwnerId, miniTier: EmploymentTier.SALES_ONLY },
      );
    }

    if (filter.status) {
      qb.andWhere('emp.status = :status', { status: filter.status });
    }

    const rows = await qb.getMany();
    if (!supervisedOwnerId) return rows;
    return rows.map((emp) =>
      emp.employerId === userId || emp.employeeId === userId
        ? emp
        : this.redactForSupervisor(emp),
    );
  }

  async findOne(userId: string, id: string, ctx?: ActorContext): Promise<Employment> {
    const employment = await this.employmentRepo.findOne({
      where: { id },
      relations: { employer: true, employee: true },
    });
    if (!employment) throw new NotFoundException('Employment not found');
    if (employment.employerId === userId || employment.employeeId === userId) {
      return employment;
    }
    // Supervisor read: their employer's minis only, pay redacted.
    const supervisedOwnerId = ctx ? this.supervisorScope(ctx) : null;
    if (
      supervisedOwnerId &&
      employment.employerId === supervisedOwnerId &&
      employment.tier === EmploymentTier.SALES_ONLY
    ) {
      return this.redactForSupervisor(employment);
    }
    throw new ForbiddenException('You are not part of this employment');
  }

  // ─── State transitions ───────────────────────────────────────────────────

  async accept(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employeeId !== userId) {
      throw new ForbiddenException('Only the employee can accept this request');
    }
    if (employment.status !== EmploymentStatus.PENDING) {
      throw new BadRequestException('Employment is not pending');
    }
    // Re-check no other open employment race
    const conflict = await this.employmentRepo.findOne({
      where: {
        employeeId: userId,
        status: In([EmploymentStatus.ACTIVE, EmploymentStatus.TERMINATION_REQUESTED]),
      },
    });
    if (conflict) {
      throw new ConflictException('You already have an active employment');
    }

    employment.status = EmploymentStatus.ACTIVE;
    employment.acceptedAt = new Date();
    return this.employmentRepo.save(employment);
  }

  async reject(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employeeId !== userId) {
      throw new ForbiddenException('Only the employee can reject this request');
    }
    if (employment.status !== EmploymentStatus.PENDING) {
      throw new BadRequestException('Employment is not pending');
    }
    employment.status = EmploymentStatus.REJECTED;
    return this.employmentRepo.save(employment);
  }


  /**
   * You cannot walk away — or be walked off — holding the branch's stock
   * (`SHOP_CUSTODY_PLAN.md` §5.4). Checked when termination is REQUESTED, so
   * the answer arrives before either party thinks the matter is settled, and
   * again at approval in case a custody was opened in between.
   *
   * The same `409 + code` shape as the account-deletion blocks, so clients can
   * act on the code rather than matching a sentence that arrives translated.
   */
  private async assertNoOpenCustody(employment: Employment): Promise<void> {
    const holding = await this.custody.hasOpenCustody(
      employment.employeeId,
      employment.orgId,
    );
    if (holding) {
      throw new ConflictException({
        message: 'Settle the stock they are holding before ending this employment',
        code: 'OPEN_CUSTODY',
      });
    }
  }

  async requestTermination(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.status !== EmploymentStatus.ACTIVE) {
      throw new BadRequestException('Only active employments can be terminated');
    }
    await this.assertNoOpenCustody(employment);
    employment.status = EmploymentStatus.TERMINATION_REQUESTED;
    employment.terminationRequestedBy = userId;
    return this.employmentRepo.save(employment);
  }

  async approveTermination(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.status !== EmploymentStatus.TERMINATION_REQUESTED) {
      throw new BadRequestException('No termination request pending');
    }
    if (employment.terminationRequestedBy === userId) {
      throw new ForbiddenException('The party who requested termination cannot approve it');
    }
    await this.assertNoOpenCustody(employment);
    employment.status = EmploymentStatus.TERMINATED;
    employment.terminatedAt = new Date();
    return this.employmentRepo.save(employment);
  }

  async cancelTermination(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.status !== EmploymentStatus.TERMINATION_REQUESTED) {
      throw new BadRequestException('No termination request pending');
    }
    if (employment.terminationRequestedBy !== userId) {
      throw new ForbiddenException('Only the party who requested termination can cancel it');
    }
    employment.status = EmploymentStatus.ACTIVE;
    employment.terminationRequestedBy = null;
    return this.employmentRepo.save(employment);
  }

  async rejectTermination(userId: string, id: string): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.status !== EmploymentStatus.TERMINATION_REQUESTED) {
      throw new BadRequestException('No termination request pending');
    }
    if (employment.terminationRequestedBy === userId) {
      throw new ForbiddenException('The party who requested termination cannot reject their own request');
    }
    employment.status = EmploymentStatus.ACTIVE;
    employment.terminationRequestedBy = null;
    return this.employmentRepo.save(employment);
  }

  // ─── Payroll: monthly pay + payroll-active toggle ────────────────────────

  async setSalary(userId: string, id: string, dto: SetSalaryDto): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employerId !== userId) {
      throw new ForbiddenException('Only the employer can set the salary');
    }
    if (employment.status === EmploymentStatus.REJECTED || employment.status === EmploymentStatus.TERMINATED) {
      throw new BadRequestException('Cannot set salary on a closed employment');
    }
    if (dto.monthlyPay === null || dto.monthlyPay === undefined) {
      employment.monthlyPay = null;
    } else {
      if (dto.monthlyPay < 0) throw new BadRequestException('Monthly pay must be non-negative');
      employment.monthlyPay = dto.monthlyPay.toFixed(4);
    }
    return this.employmentRepo.save(employment);
  }

  async setPayrollActive(userId: string, id: string, dto: SetPayrollActiveDto): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employerId !== userId) {
      throw new ForbiddenException('Only the employer can change payroll status');
    }
    if (employment.status === EmploymentStatus.REJECTED || employment.status === EmploymentStatus.TERMINATED) {
      throw new BadRequestException('Cannot change payroll status on a closed employment');
    }
    employment.payrollActive = dto.active;
    return this.employmentRepo.save(employment);
  }

  /**
   * Employer sets the share of an employee's sales they may spend on expenses.
   * For a mini (SALES_ONLY) the cap runs over the open handover cycle; for a
   * full employee it runs over each calendar day (resets the next day), against
   * what that employee personally sold that day. Always in force (2% by
   * default), so there is no "clear it" — an employer who wants an employee
   * effectively unrestricted sets a high percentage.
   */
  async setExpenseAllowance(
    userId: string,
    id: string,
    dto: SetExpenseAllowanceDto,
  ): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employerId !== userId) {
      throw new ForbiddenException('Only the employer can set an expense allowance');
    }
    const value = Number(dto.expenseAllowancePct);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new BadRequestException('Allowance must be between 0 and 100 percent');
    }
    employment.expenseAllowancePct = dto.expenseAllowancePct;
    return this.employmentRepo.save(employment);
  }

  /**
   * Employer sets (or clears) a mini's commission: a percentage of the sold
   * value of each APPROVED handover, paid by the employer on top of — or
   * instead of — a monthly pay. The rate is sealed onto each handover at
   * approval, so it starts counting with the first handover approved after it
   * was set and changing it never rewrites what past handovers earned.
   */
  async setCommission(
    userId: string,
    id: string,
    dto: SetCommissionDto,
  ): Promise<Employment> {
    const employment = await this.findOne(userId, id);
    if (employment.employerId !== userId) {
      throw new ForbiddenException('Only the employer can set a commission');
    }
    if (employment.tier !== EmploymentTier.SALES_ONLY) {
      throw new BadRequestException('Commission applies to mini employees only — they earn it on handovers');
    }
    if (employment.status === EmploymentStatus.REJECTED || employment.status === EmploymentStatus.TERMINATED) {
      throw new BadRequestException('Cannot set a commission on a closed employment');
    }
    if (dto.commissionPct === null || dto.commissionPct === undefined) {
      employment.commissionPct = null;
    } else {
      employment.commissionPct = dto.commissionPct.toFixed(2);
    }
    return this.employmentRepo.save(employment);
  }

  /**
   * Attach a role to an employment, or clear it with `roleId: null`.
   *
   * Clearing is a WIDENING action, not a tidy-up: no role means the tier's
   * default access, which is broader than most roles. The dashboard should word
   * it as "remove all restrictions", never as "remove access".
   */
  async setRole(
    ctx: ActorContext,
    id: string,
    roleId: string | null,
  ): Promise<Employment> {
    const userId = ctx.effectiveOwnerId;
    const employment = await this.findOne(userId, id, ctx);
    if (employment.employerId !== userId) {
      throw new ForbiddenException('Only the employer can set an employee\'s role');
    }
    if (
      employment.status === EmploymentStatus.REJECTED ||
      employment.status === EmploymentStatus.TERMINATED
    ) {
      throw new BadRequestException('Cannot set a role on a closed employment');
    }
    if (roleId !== null) {
      // Scoped to this employer: one employer must never be able to attach
      // another's role, which would leak the role's name and service list.
      const role = await this.employeeRoleRepo.findOne({
        where: { id: roleId, orgId: ctx.orgId },
      });
      if (!role) throw new NotFoundException('Role not found');
    }
    employment.roleId = roleId;
    return this.employmentRepo.save(employment);
  }

  // ─── Helpers used by other modules ───────────────────────────────────────

  /** Returns the single open employment row where this user is the employee, or null. */
  async findActiveAsEmployee(employeeId: string): Promise<Employment | null> {
    return this.employmentRepo.findOne({
      where: {
        employeeId,
        status: In([EmploymentStatus.ACTIVE, EmploymentStatus.TERMINATION_REQUESTED]),
      },
      // `role` feeds JwtAuthGuard's @RequiresService check. Joined here rather
      // than fetched separately because the guard already runs this query on
      // every authenticated request — a second round-trip per request would be
      // pure overhead.
      relations: { employer: true, role: true },
    });
  }

  /**
   * Like {@link findActiveAsEmployee} but also matches a PENDING invite. Used by
   * mini-employee pairing: a freshly-created mini is PENDING and must be able to
   * pair (obtain a JWT) so they can accept the invite on the app. The request
   * guard still uses findActiveAsEmployee, so a PENDING mini can't yet operate.
   */
  async findOpenAsEmployee(employeeId: string): Promise<Employment | null> {
    return this.employmentRepo.findOne({
      where: {
        employeeId,
        status: In([
          EmploymentStatus.PENDING,
          EmploymentStatus.ACTIVE,
          EmploymentStatus.TERMINATION_REQUESTED,
        ]),
      },
      relations: { employer: true },
    });
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private async resolveEmployee(dto: CreateEmploymentDto): Promise<User> {
    if (dto.employeeUserId) {
      const user = await this.userRepo.findOne({ where: { id: dto.employeeUserId } });
      if (!user) throw new NotFoundException('Employee user not found');
      return user;
    }
    if (!dto.emailOrPhone) {
      throw new BadRequestException('Provide employeeUserId or emailOrPhone');
    }
    const user = await this.userRepo.findOne({
      where: [{ email: dto.emailOrPhone }, { phone: dto.emailOrPhone }],
    });
    if (!user) throw new NotFoundException('Employee user not found');
    return user;
  }

  private async assertNoOpenEmployment(employeeId: string): Promise<void> {
    const open = await this.employmentRepo.findOne({
      where: { employeeId, status: In(OPEN_STATUSES) },
    });
    if (open) {
      throw new ConflictException('Employee already has an open employment');
    }
  }

  private async generateUniqueUsername(name: string): Promise<string> {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 16) || 'mini';
    for (let attempt = 0; attempt < 8; attempt++) {
      const suffix = randomBytes(3).toString('hex');
      const candidate = `${base}_${suffix}`;
      const exists = await this.userRepo.findOne({ where: { username: candidate } });
      if (!exists) return candidate;
    }
    throw new ConflictException('Could not generate a unique username — try again');
  }
}

function generatePairingCode(): string {
  // 10-char base32-ish code, easy to read aloud — excludes ambiguous chars.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}
