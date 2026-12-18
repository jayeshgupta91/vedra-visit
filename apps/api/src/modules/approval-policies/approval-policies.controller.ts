/**
 * @file approval-policies.controller.ts
 * @module approval-policies
 *
 * Approval policy administration routes (contracts/approvals.ts, ADR-034). Thin: Zod DTOs,
 * permission decorators, logic in ApprovalPoliciesService.
 *
 *   GET  /admin/approval-policies                  config.manage
 *   POST /admin/approval-policies                  config.manage  CONFIG.POLICY_CREATED
 *   PUT  /admin/approval-policies/:id              config.manage  CONFIG.POLICY_PUBLISHED (version + 1)
 *   POST /admin/approval-policies/:id/status       config.manage  CONFIG.POLICY_ACTIVATED / DEACTIVATED
 *   GET  /admin/approval-policies/:id/versions     config.manage
 *   PUT  /admin/visitor-types/:id/approval-policy  config.manage  CONFIG.VISITOR_TYPE_POLICY_LINKED
 */
import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  type ApprovalPolicy,
  ApprovalPolicyCreateSchema,
  ApprovalPolicyStatusSchema,
  type ApprovalPolicyVersion,
  VisitorTypePolicyLinkSchema,
} from '@entrygate/shared';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

/** Create / publish body. */
class PolicyDto extends createZodDto(ApprovalPolicyCreateSchema) {}
/** `{ isActive }`. */
class PolicyStatusDto extends createZodDto(ApprovalPolicyStatusSchema) {}
/** `{ policyId | null }`. */
class PolicyLinkDto extends createZodDto(VisitorTypePolicyLinkSchema) {}

/** Approval policy CRUD and versions. */
@Controller('admin/approval-policies')
@RequirePermission('config.manage')
export class ApprovalPoliciesController {
  /** @param policies - Service. */
  constructor(private readonly policies: ApprovalPoliciesService) {}

  /** @returns All policies with their linked visitor types. */
  @Get()
  async list(): Promise<{ items: ApprovalPolicy[] }> {
    return { items: await this.policies.list() };
  }

  /** @returns The new policy (version 1, active). */
  @Post()
  create(@Body() body: PolicyDto): Promise<ApprovalPolicy> {
    return this.policies.create(body);
  }

  /** @returns The policy at its new version. */
  @Put(':id')
  publish(@Param('id', UuidParam) id: string, @Body() body: PolicyDto): Promise<ApprovalPolicy> {
    return this.policies.publish(id, body);
  }

  /** @returns The policy after (de)activation. */
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: PolicyStatusDto): Promise<ApprovalPolicy> {
    return this.policies.setStatus(id, body.isActive);
  }

  /** @returns Published versions, newest first. */
  @Get(':id/versions')
  async versions(@Param('id', UuidParam) id: string): Promise<{ items: ApprovalPolicyVersion[] }> {
    return { items: await this.policies.versions(id) };
  }
}

/** Links a policy to a visitor type (separate prefix: it changes the visitor type row). */
@Controller('admin/visitor-types')
@RequirePermission('config.manage')
export class VisitorTypePolicyController {
  /** @param policies - Service. */
  constructor(private readonly policies: ApprovalPoliciesService) {}

  /** @returns `{ policyId }` now linked (null = unlinked). */
  @Put(':id/approval-policy')
  link(@Param('id', UuidParam) id: string, @Body() body: PolicyLinkDto): Promise<{ policyId: string | null }> {
    return this.policies.linkVisitorType(id, body.policyId);
  }
}
