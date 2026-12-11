import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import {
  User,
  Organization,
  Shop,
  OrganizationOwnershipHistory,
  InventoryEntry,
  SupplierDebt,
  DebtorCredit,
  Payment,
  SaleTransaction,
  ConsignmentRequest,
  ConsignmentItem,
  ConsignmentTeamMember,
  ExchangeRate,
  ExternalContact,
  ExternalTransaction,
  StockMovement,
  Expense,
  Withdrawal,
  Employment,
  EmployeeRole,
  ProductPrice,
  SalaryPayment,
  MiniSettlement,
  MiniSettlementItem,
  MiniExpense,
  MiniTeamMember,
  ProductGroup,
  ProductVariant,
  QuantityDiscount,
  StockCustody,
  StockIssue,
  StockIssueItem,
  CustodyTeamMember,
  CustodyHandover,
  CustodyHandoverItem,
  CustodyHandoverAdjustment,
  BranchTransfer,
  BranchTransferItem,
  BranchTransferLotDraw,
  BranchBalance,
  BranchGivenPrice,
  RememberedSellingPrice,
  MiniProfitWithdrawal,
  BranchPayment,
  ConsignmentLotDraw,
} from './entities';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { InventoryModule } from './inventory/inventory.module';
import { SalesModule } from './sales/sales.module';
import { PaymentsModule } from './payments/payments.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ConsignmentsModule } from './consignments/consignments.module';
import { CurrencyModule } from './currency/currency.module';
import { ExternalContactsModule } from './external-contacts/external-contacts.module';
import { StockMovementsModule } from './stock-movements/stock-movements.module';
import { ExpensesModule } from './expenses/expenses.module';
import { WithdrawalsModule } from './withdrawals/withdrawals.module';
import { MiniProfitsModule } from './mini-profits/mini-profits.module';
import { EmploymentsModule } from './employments/employments.module';
import { EmployeeRolesModule } from './employee-roles/employee-roles.module';
import { SalaryPaymentsModule } from './salary-payments/salary-payments.module';
import { PricingModule } from './pricing/pricing.module';
import { ActivityLogsModule } from './activity-logs/activity-logs.module';
import { MiniSettlementsModule } from './mini-settlements/mini-settlements.module';
import { SyncModule } from './sync/sync.module';
import { AppVersionModule } from './app-version/app-version.module';
import { ShopsModule } from './shops/shops.module';
import { ProductGroupsModule } from './product-groups/product-groups.module';
import { QuantityDiscountsModule } from './quantity-discounts/quantity-discounts.module';
import { CustodyModule } from './custody/custody.module';
import { BranchTransfersModule } from './branch-transfers/branch-transfers.module';
import { CustodyAccessModule } from './common/services/custody-access.module';

@Module({
  imports: [
    // Config — loads .env, available globally
    ConfigModule.forRoot({ isGlobal: true }),

    // TypeORM — PostgreSQL
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        url: config.get<string>('DATABASE_URL'),
        entities: [
          User,
          Organization,
          Shop,
          OrganizationOwnershipHistory,
          InventoryEntry,
          SupplierDebt,
          DebtorCredit,
          Payment,
          SaleTransaction,
          ConsignmentRequest,
          ConsignmentItem,
          ConsignmentTeamMember,
          ExchangeRate,
          ExternalContact,
          ExternalTransaction,
          StockMovement,
          Expense,
          Withdrawal,
          Employment,
          EmployeeRole,
          ProductPrice,
          SalaryPayment,
          MiniSettlement,
          MiniSettlementItem,
          MiniExpense,
          MiniTeamMember,
          ProductGroup,
          ProductVariant,
          QuantityDiscount,
          StockCustody,
          StockIssue,
          StockIssueItem,
          CustodyTeamMember,
          CustodyHandover,
          CustodyHandoverItem,
          CustodyHandoverAdjustment,
          BranchTransfer,
          BranchTransferItem,
          BranchTransferLotDraw,
          BranchBalance,
          BranchGivenPrice,
          RememberedSellingPrice,
          MiniProfitWithdrawal,
          BranchPayment,
          ConsignmentLotDraw,
        ],
        // Synchronize is OFF everywhere (including dev). All schema changes go
        // through migrations, so development exercises the exact same migration
        // path as production — no auto-sync drift that could mask a broken or
        // non-idempotent migration until it fails in prod.
        synchronize: false,
        migrations: [__dirname + '/database/migrations/*.{ts,js}'],
        logging: config.get<string>('NODE_ENV') === 'development',
      }),
    }),

    // Rate limiting — 100 requests per minute globally; login endpoint is more restricted
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),

    // Feature modules
    AuthModule,
    UsersModule,
    InventoryModule,
    SalesModule,
    PaymentsModule,
    DashboardModule,
    ConsignmentsModule,
    CurrencyModule,
    ExternalContactsModule,
    StockMovementsModule,
    ExpensesModule,
    WithdrawalsModule,
    MiniProfitsModule,
    EmploymentsModule,
    EmployeeRolesModule,
    SalaryPaymentsModule,
    PricingModule,
    ActivityLogsModule,
    MiniSettlementsModule,
    ProductGroupsModule,
    QuantityDiscountsModule,
    CustodyModule,
    BranchTransfersModule,
    CustodyAccessModule,
    SyncModule,
    AppVersionModule,
    ShopsModule,
  ],
  providers: [
    // Apply throttle guard globally
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
