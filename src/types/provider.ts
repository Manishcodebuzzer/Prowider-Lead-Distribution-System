import type {
  ProviderRuleRole,
  ProviderServiceRoleEntry,
} from "@/config/distribution-rules";

export interface ProviderQuotaSummaryDto {
  month: string;
  quotaLimit: number;
  usedCount: number;
  remaining: number;
  persisted: boolean;
}

export interface ProviderQuotaDto {
  id: string;
  month: string;
  quotaLimit: number;
  usedCount: number;
  remaining: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderServiceSummaryDto {
  serviceId: string;
  serviceName: string;
  serviceSlug: string;
  serviceIsActive: boolean;
  role: ProviderRuleRole;
  mappedAt: string;
}

export interface ProviderDto {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  isActive: boolean;
  monthlyQuota: number;
  services: ProviderServiceSummaryDto[];
  currentMonthQuota: ProviderQuotaSummaryDto;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderDetailDto extends ProviderDto {
  ruleImpacts: ProviderServiceRoleEntry[];
}

export interface ProviderStatusResultDto {
  provider: {
    id: string;
    name: string;
    email: string | null;
    isActive: boolean;
    updatedAt: string;
  };
  ruleImpacts: ProviderServiceRoleEntry[];
}
