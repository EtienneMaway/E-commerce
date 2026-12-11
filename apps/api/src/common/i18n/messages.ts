/**
 * French translations for all user-facing API error messages.
 * Keys are the original English messages (exact match or regex pattern).
 */

interface Translation {
  /** Regex to match the English message */
  pattern: RegExp;
  /** Returns the French version, with optional captured groups */
  fr: (match: RegExpMatchArray) => string;
}

export const FR_TRANSLATIONS: Translation[] = [
  // ─── Expense spending limits (code EXPENSE_OVER_LIMIT) ───────────────────
  {
    pattern: /^This expense is more than what is left to spend: (.+) FC or \$(.+)\.$/,
    fr: (m) => `Cette dépense dépasse ce qu'il vous reste à dépenser : ${m[1]} FC ou ${m[2]} $.`,
  },
  {
    pattern: /^This expense is more than what is left to spend: \$(.+)\.$/,
    fr: (m) => `Cette dépense dépasse ce qu'il vous reste à dépenser : ${m[1]} $.`,
  },
  {
    pattern:
      /^Daily expenses are capped at (\S+)% of what you sell that day\. You have sold (\S+) that day, giving you (\S+) to spend — (\S+) already spent, so (\S+) left\.$/,
    fr: (m) =>
      `Vos dépenses du jour sont limitées à ${m[1]} % de ce que vous vendez. Vous avez vendu ${m[2]} ce jour-là, ` +
      `soit ${m[3]} à dépenser — ${m[4]} déjà dépensés, il reste donc ${m[5]}.`,
  },
  {
    pattern:
      /^Expenses are capped at (\S+)% of your profit\. You have made (.+) FC profit this round, giving you (.+) FC to spend — (.+) FC already claimed, so (.+) FC left\.$/,
    fr: (m) =>
      `Vos dépenses sont limitées à ${m[1]} % de votre bénéfice. Vous avez fait ${m[2]} FC de bénéfice sur ce tour, ` +
      `soit ${m[3]} FC à dépenser — ${m[4]} FC déjà déclarés, il reste donc ${m[5]} FC.`,
  },
  // ─── Selling below cost (owner only) ─────────────────────────────────────
  {
    pattern: /^Only the owner can sell below the buying or agreed price \((.+)\)\.$/,
    fr: (m) => `Seul le propriétaire peut vendre en dessous du prix d'achat ou convenu (${m[1]}).`,
  },
  {
    pattern: /^Only the owner can price below the buying or agreed price \((.+)\)\.$/,
    fr: (m) => `Seul le propriétaire peut fixer un prix en dessous du prix d'achat ou convenu (${m[1]}).`,
  },
  {
    pattern:
      /^Expenses are capped at (\S+)% of what you have sold\. You have sold (.+) FC this round, giving you (.+) FC to spend — (.+) FC already claimed, so (.+) FC left\.$/,
    fr: (m) =>
      `Vos dépenses sont limitées à ${m[1]} % de ce que vous avez vendu. Vous avez vendu ${m[2]} FC sur ce tour, ` +
      `soit ${m[3]} FC à dépenser — ${m[4]} FC déjà déclarés, il reste donc ${m[5]} FC.`,
  },
  // ─── Branch transfers ────────────────────────────────────────────────────
  {
    pattern: /^Only the owner or the person in charge of this branch can do this$/,
    fr: () => 'Seul le propriétaire ou le responsable de cette boutique peut faire cela',
  },
  {
    pattern: /^Choose a different branch to send to$/,
    fr: () => 'Choisissez une autre boutique comme destination',
  },
  {
    pattern: /^Branch not found$/,
    fr: () => 'Boutique introuvable',
  },
  {
    pattern: /^That branch is closed$/,
    fr: () => 'Cette boutique est fermée',
  },
  {
    pattern: /^"(.+)" appears twice — combine the quantities$/,
    fr: (m) => `« ${m[1]} » apparaît deux fois — regroupez les quantités`,
  },
  {
    pattern: /^Not enough stock for "(.+)" — available (\d+), requested (\d+)$/,
    fr: (m) => `Stock insuffisant pour « ${m[1]} » — disponible ${m[2]}, demandé ${m[3]}`,
  },
  {
    pattern: /^This transfer is not addressed to this branch$/,
    fr: () => "Ce transfert n'est pas destiné à cette boutique",
  },
  {
    pattern: /^Only the sending branch can cancel this transfer$/,
    fr: () => "Seule la boutique d'envoi peut annuler ce transfert",
  },
  {
    pattern: /^Transfer not found$/,
    fr: () => 'Transfert introuvable',
  },
  {
    pattern: /^This transfer has already been answered$/,
    fr: () => 'Ce transfert a déjà reçu une réponse',
  },
  {
    pattern: /^Size not found for "(.+)"$/,
    fr: (m) => `Taille introuvable pour « ${m[1]} »`,
  },
  {
    pattern: /^System rate not set — configure the USD → FC rate in Settings before recording FC payments$/,
    fr: () =>
      "Taux système non défini — configurez le taux USD → FC dans les Paramètres avant d'enregistrer des paiements en FC",
  },
  {
    pattern: /^This branch owes nothing to that branch$/,
    fr: () => 'Cette boutique ne doit rien à cette boutique-là',
  },
  {
    pattern: /^Payment is more than this branch owes$/,
    fr: () => 'Le paiement dépasse ce que cette boutique doit',
  },
  {
    pattern: /^A payment to that branch is still waiting to be confirmed$/,
    fr: () => 'Un paiement vers cette boutique attend encore sa confirmation',
  },
  {
    pattern: /^This payment is not addressed to this branch$/,
    fr: () => "Ce paiement n'est pas destiné à cette boutique",
  },
  {
    pattern: /^Payment not found$/,
    fr: () => 'Paiement introuvable',
  },
  {
    pattern: /^This payment has already been answered$/,
    fr: () => 'Ce paiement a déjà reçu une réponse',
  },
  {
    pattern: /^Cannot rename while this product is in transit between branches\. Wait until the transfer is received or rejected\.$/,
    fr: () =>
      "Impossible de renommer pendant que ce produit est en transit entre boutiques. Attendez que le transfert soit reçu ou refusé.",
  },
  {
    pattern: /^Settle the transfers and balances between this branch and the others before closing it$/,
    fr: () =>
      'Réglez les transferts et les soldes entre cette boutique et les autres avant de la fermer',
  },
  {
    pattern: /^Goods sent from this volume to another branch are still in transit — wait until they are received or rejected$/,
    fr: () =>
      'Des marchandises envoyées depuis ce volume vers une autre boutique sont encore en transit — attendez leur réception ou leur refus',
  },
  {
    pattern: /^Goods you sent to another branch are still in transit — wait until they are received or rejected$/,
    fr: () =>
      'Les marchandises que vous avez envoyées à une autre boutique sont encore en transit — attendez leur réception ou leur refus',
  },
  {
    pattern: /^A payment you made to another branch is still waiting to be confirmed$/,
    fr: () => 'Un paiement que vous avez fait à une autre boutique attend encore sa confirmation',
  },
  // ─── Shops / branches ────────────────────────────────────────────────────
  {
    pattern: /^A branch with this name already exists$/,
    fr: () => 'Une boutique portant ce nom existe déjà',
  },
  {
    pattern: /^Make another branch the default before closing this one$/,
    fr: () => 'Définissez une autre boutique par défaut avant de fermer celle-ci',
  },
  {
    pattern: /^Reopen this branch before making it the default$/,
    fr: () => 'Rouvrez cette boutique avant de la définir par défaut',
  },
  {
    pattern: /^Move or release the employees at this branch before closing it$/,
    fr: () => 'Transférez ou libérez les employés de cette boutique avant de la fermer',
  },
  {
    pattern: /^The default branch cannot be deleted$/,
    fr: () => 'La boutique par défaut ne peut pas être supprimée',
  },
  {
    pattern: /^This branch has records — close it instead of deleting it$/,
    fr: () => 'Cette boutique a des enregistrements — fermez-la au lieu de la supprimer',
  },
  // ─── Business ownership ──────────────────────────────────────────────────
  {
    pattern: /^Only the owner can transfer this business$/,
    fr: () => "Seul le propriétaire peut transférer cette entreprise",
  },
  {
    pattern: /^Only the owner can cancel this transfer$/,
    fr: () => 'Seul le propriétaire peut annuler ce transfert',
  },
  {
    pattern: /^You already own this business$/,
    fr: () => 'Vous possédez déjà cette entreprise',
  },
  {
    pattern: /^No pending transfer for this business$/,
    fr: () => 'Aucun transfert en attente pour cette entreprise',
  },
  {
    pattern: /^That account does not exist$/,
    fr: () => "Ce compte n'existe pas",
  },
  {
    pattern: /^That account is closed$/,
    fr: () => 'Ce compte est fermé',
  },
  {
    pattern: /^An employee profile cannot own a business — they need their own account$/,
    fr: () =>
      "Un profil employé ne peut pas posséder une entreprise — il lui faut son propre compte",
  },
  // ─── Closing an account ──────────────────────────────────────────────────
  {
    pattern: /^Transfer your business to someone else before closing this account$/,
    fr: () => 'Transférez votre entreprise à quelqu\'un avant de fermer ce compte',
  },
  {
    pattern: /^Leave your job before closing this account$/,
    fr: () => 'Quittez votre emploi avant de fermer ce compte',
  },
  {
    pattern: /^Hand back the stock you are holding before closing this account$/,
    fr: () => 'Restituez le stock que vous détenez avant de fermer ce compte',
  },
  {
    pattern: /^Finish your pending handover before closing this account$/,
    fr: () => 'Terminez votre remise en attente avant de fermer ce compte',
  },
  {
    pattern: /^This employee is still holding stock — settle the handover first$/,
    fr: () => "Cet employé détient encore du stock — réglez d'abord la remise",
  },
  {
    pattern: /^This employee has a pending handover — approve or reject it first$/,
    fr: () => "Cet employé a une remise en attente — approuvez-la ou rejetez-la d'abord",
  },
  {
    pattern: /^Select a shop for this action$/,
    fr: () => 'Sélectionnez une boutique pour cette action',
  },
  {
    pattern: /^You are assigned to a different branch$/,
    fr: () => 'Vous êtes affecté à une autre boutique',
  },
  {
    pattern: /^Branch not found$/,
    fr: () => 'Boutique introuvable',
  },
  {
    pattern: /^This branch is closed — reopen it to make changes$/,
    fr: () => 'Cette boutique est fermée — rouvrez-la pour la modifier',
  },
  {
    pattern: /^No business found for this account$/,
    fr: () => 'Aucune entreprise trouvée pour ce compte',
  },
  {
    pattern: /^No business found for this employment$/,
    fr: () => "Aucune entreprise trouvée pour cet emploi",
  },
  {
    pattern: /^No branch found for this employment$/,
    fr: () => 'Aucune boutique trouvée pour cet emploi',
  },
  // ─── Auth ────────────────────────────────────────────────────────────────
  {
    pattern: /^Email already registered$/,
    fr: () => 'Email déjà enregistré',
  },
  {
    pattern: /^Phone already registered$/,
    fr: () => 'Numéro de téléphone déjà enregistré',
  },
  {
    pattern: /^Username already taken$/,
    fr: () => "Nom d'utilisateur déjà utilisé",
  },
  {
    pattern: /^Invalid credentials$/,
    fr: () => 'Identifiants invalides',
  },
  {
    pattern: /^Token user not found$/,
    fr: () => 'Utilisateur introuvable',
  },
  {
    pattern: /^Unauthorized$/i,
    fr: () => 'Non autorisé',
  },
  {
    pattern: /^Account deleted$/,
    fr: () => 'Compte supprimé',
  },
  {
    pattern: /^Account pending deletion$/,
    fr: () => 'Compte en attente de suppression',
  },
  {
    pattern: /^Account is already pending deletion$/,
    fr: () => 'Le compte est déjà en attente de suppression',
  },
  {
    pattern: /^Account has already been anonymized and cannot be restored$/,
    fr: () => 'Le compte a déjà été anonymisé et ne peut plus être restauré',
  },
  {
    pattern: /^Grace period has expired$/,
    fr: () => 'Le délai de grâce a expiré',
  },
  {
    pattern: /^Current password is incorrect$/,
    fr: () => 'Le mot de passe actuel est incorrect',
  },
  {
    pattern: /^Password is incorrect$/,
    fr: () => 'Le mot de passe est incorrect',
  },
  {
    pattern: /^New password must differ from the current password$/,
    fr: () => 'Le nouveau mot de passe doit être différent de l’actuel',
  },
  {
    pattern: /^At least one of email or phone is required$/,
    fr: () => 'Au moins un e-mail ou un numéro de téléphone est requis',
  },
  {
    pattern: /^Employee profiles are managed by the employer$/,
    fr: () => 'Les profils des employés sont gérés par l’employeur',
  },
  {
    pattern: /^Employee profiles are deleted by the employer$/,
    fr: () => 'Les profils des employés sont supprimés par l’employeur',
  },
  {
    pattern: /^Mini-employee accounts do not use a password$/,
    fr: () => 'Les comptes mini-employés n’utilisent pas de mot de passe',
  },

  // ─── Inventory ───────────────────────────────────────────────────────────
  {
    pattern: /^Supplier user not found$/,
    fr: () => 'Fournisseur introuvable',
  },
  {
    pattern: /^You cannot be your own supplier$/,
    fr: () => 'Vous ne pouvez pas être votre propre fournisseur',
  },
  {
    pattern: /^Debtor user not found$/,
    fr: () => 'Débiteur introuvable',
  },
  {
    pattern: /^Insufficient stock\. Available: (\d+), requested: (\d+)$/,
    fr: (m) => `Stock insuffisant. Disponible : ${m[1]}, demandé : ${m[2]}`,
  },
  {
    pattern: /^No stock found for product "(.+)"$/,
    fr: (m) => `Aucun stock trouvé pour le produit "${m[1]}"`,
  },

  // ─── Sales ───────────────────────────────────────────────────────────────
  {
    pattern: /^Selling price is at or below unit cost\. Potential loss:/,
    fr: () => "Le prix de vente est inférieur ou égal au coût unitaire. Perte potentielle :",
  },

  // ─── Payments ────────────────────────────────────────────────────────────
  {
    pattern: /^No supplier debt record found for this supplier$/,
    fr: () => 'Aucune dette fournisseur trouvée pour ce fournisseur',
  },
  {
    pattern: /^No debtor credit record found for this debtor$/,
    fr: () => 'Aucun crédit débiteur trouvé pour ce débiteur',
  },
  {
    pattern: /^Payment amount must be greater than zero$/,
    fr: () => 'Le montant du paiement doit être supérieur à zéro',
  },

  // ─── Consignments ────────────────────────────────────────────────────────
  {
    pattern: /^Consignment not found$/,
    fr: () => 'Consignation introuvable',
  },
  {
    pattern: /^Only the supplier can cancel this consignment$/,
    fr: () => 'Seul le fournisseur peut annuler cette consignation',
  },
  {
    pattern: /^Only the debtor can confirm or reject this consignment$/,
    fr: () => 'Seul le débiteur peut confirmer ou rejeter cette consignation',
  },
  {
    pattern: /^Consignment is not pending$/,
    fr: () => "La consignation n'est pas en attente",
  },
  {
    pattern: /^You cannot consign to yourself$/,
    fr: () => 'Vous ne pouvez pas vous consigner à vous-même',
  },
  {
    pattern: /^Insufficient stock to consign/,
    fr: () => 'Stock insuffisant pour la consignation',
  },

  // ─── Currency ────────────────────────────────────────────────────────────
  {
    pattern: /^Exchange rate has not been set$/,
    fr: () => "Le taux de change n'a pas encore été défini",
  },
  {
    pattern: /^Exchange rate must be greater than zero$/,
    fr: () => 'Le taux de change doit être supérieur à zéro',
  },

  // ─── Dashboard ───────────────────────────────────────────────────────────
  {
    pattern: /^No supplier relationship found$/,
    fr: () => 'Aucune relation fournisseur trouvée',
  },
  {
    pattern: /^No debtor relationship found$/,
    fr: () => 'Aucune relation débiteur trouvée',
  },

  // ─── Sized products (carton with variants) ───────────────────────────────
  {
    pattern: /^Size not found$/,
    fr: () => 'Taille introuvable',
  },
  {
    pattern: /^Product group not found$/,
    fr: () => 'Groupe de produits introuvable',
  },
  {
    pattern: /^A product group named "(.+)" already exists$/,
    fr: (m) => `Un groupe de produits nommé "${m[1]}" existe déjà`,
  },
  {
    pattern: /^A simple product named "(.+)" already exists\. Choose a different name\.$/,
    fr: (m) => `Un produit simple nommé "${m[1]}" existe déjà. Choisissez un autre nom.`,
  },
  {
    pattern: /^A sized product named "(.+)" already exists\. Add stock from the sized-product form instead\.$/,
    fr: (m) =>
      `Un produit à tailles nommé "${m[1]}" existe déjà. Ajoutez le stock depuis le formulaire de produit à tailles.`,
  },
  {
    pattern: /^Size "(.+)" already exists in this group$/,
    fr: (m) => `La taille "${m[1]}" existe déjà dans ce groupe`,
  },
  {
    pattern: /^Duplicate size labels in the group$/,
    fr: () => 'Étiquettes de taille en double dans le groupe',
  },
  {
    pattern: /^Cannot remove a size that still has (\d+) pieces in stock/,
    fr: (m) =>
      `Impossible de retirer une taille qui a encore ${m[1]} pièces en stock. Vendez-la ou ajustez-la à zéro d'abord.`,
  },
  {
    pattern: /^Whole-carton selling is not enabled for this product$/,
    fr: () => "La vente au carton complet n'est pas activée pour ce produit",
  },
  {
    pattern: /^This product has no carton composition$/,
    fr: () => "Ce produit n'a pas de composition de carton",
  },
  {
    pattern: /^groupId is required for a carton sale$/,
    fr: () => 'groupId est requis pour une vente au carton',
  },
  {
    pattern: /^qtySold is required for a non-carton sale$/,
    fr: () => 'qtySold est requis pour une vente hors carton',
  },
  {
    pattern: /^Insufficient stock for size "(.+)"\. Need (\d+), have (\d+)\.$/,
    fr: (m) => `Stock insuffisant pour la taille "${m[1]}". Besoin de ${m[2]}, disponible ${m[3]}.`,
  },
  {
    pattern: /^Cannot allocate carton price/,
    fr: () => "Impossible de répartir le prix du carton — les tailles n'ont pas de prix de vente",
  },
  {
    pattern: /^Carton selling price must be higher than the carton buying price$/,
    fr: () => 'Le prix de vente du carton doit être supérieur au prix d’achat du carton',
  },
  {
    pattern: /^Group rename is not supported while there is active consigned/,
    fr: () =>
      'Le renommage du groupe est impossible tant que du stock consigné actif existe. Réglez ces consignations d’abord.',
  },
  {
    pattern: /^Another product already uses the name "(.+)"/,
    fr: (m) => `Un autre produit utilise déjà le nom "${m[1]}". Choisissez un autre nom.`,
  },

  // ─── Permissions (tier + role services) ──────────────────────────────────
  {
    pattern: /^Your role does not include this feature — ask your employer to enable it$/,
    fr: () =>
      "Votre rôle ne comprend pas cette fonctionnalité — demandez à votre employeur de l'activer",
  },
  {
    pattern: /^This action is not permitted for mini employees$/,
    fr: () => 'Cette action n\'est pas autorisée pour les mini-employés',
  },
  {
    pattern: /^This action is not permitted while acting on behalf of an employer$/,
    fr: () =>
      "Cette action n'est pas autorisée lorsque vous agissez pour le compte d'un employeur",
  },

  // ─── Validation (class-validator) ────────────────────────────────────────
  {
    pattern: /^Forbidden resource$/i,
    fr: () => 'Accès refusé',
  },
  {
    pattern: /^Not Found$/i,
    fr: () => 'Ressource introuvable',
  },
];

/**
 * Translates an English error message to the target locale.
 * Returns the original message if no translation is found.
 */
export function translateMessage(message: string, locale: string): string {
  if (locale !== 'fr') return message;

  for (const entry of FR_TRANSLATIONS) {
    const match = message.match(entry.pattern);
    if (match) {
      return entry.fr(match);
    }
  }

  return message;
}
