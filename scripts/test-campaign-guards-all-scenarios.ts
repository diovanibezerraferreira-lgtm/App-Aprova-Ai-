
import { sendCampaignEmailWithGuards } from '../api/_emailService.js';

class MockDocRef {
  constructor(
    public path: string,
    private store: Map<string, any>
  ) {}

  collection(subName: string) {
    return {
      doc: (subId: string) =>
        new MockDocRef(`${this.path}/${subName}/${subId}`, this.store)
    };
  }

  async get() {
    const data = this.store.get(this.path);

    return {
      exists: data !== undefined,
      data: () => data
    };
  }
}

class MockFirestore {
  private store = new Map<string, any>();

  setDoc(path: string, data: any) {
    this.store.set(path, data);
  }

  collection(name: string) {
    return {
      doc: (id: string) =>
        new MockDocRef(`/${name}/${id}`, this.store)
    };
  }
}

async function runAllEightScenarios() {
  console.log('\nTESTE DOS 8 CENÁRIOS DE PROTEÇÃO\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, name: string) {
    if (condition) {
      console.log(`[PASS] ${name}`);
      passed++;
    } else {
      console.error(`[FAIL] ${name}`);
      failed++;
    }
  }

  // 1. E-mail inválido
  {
    const res = await sendCampaignEmailWithGuards({
      uid: 'user_1',
      to: 'invalid-email-format',
      campaignId: 'camp_1',
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'INVALID_RECIPIENT_EMAIL',
      '1. E-mail inválido'
    );
  }

  // 2. Sem consentimento LGPD
  {
    const db = new MockFirestore();

    db.setDoc('/users/user_2', {
      consents: { email: false },
      isPremium: false
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_2',
      to: 'user2@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'LGPD_CONSENT_REQUIRED',
      '2. Ausência de consentimento LGPD'
    );
  }

  // 3. Usuário Premium ativo
  {
    const db = new MockFirestore();

    const futureDate = new Date(
      Date.now() + 86400000 * 30
    ).toISOString();

    db.setDoc('/users/user_3', {
      consents: { email: true },
      isPremium: true,
      subscriptionStatus: 'ACTIVE',
      premiumUntil: futureDate
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_3',
      to: 'user3@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'USER_HAS_ACTIVE_PREMIUM',
      '3. Usuário Premium ativo'
    );
  }

  // 4. Usuário gratuito elegível: simulação sem envio
  {
    const db = new MockFirestore();
    let fetchCalled = false;

    db.setDoc('/users/user_4', {
      consents: { email: true },
      isPremium: false,
      subscriptionStatus: 'NONE'
    });

    const mockFetch = async () => {
      fetchCalled = true;

      return {
        ok: true,
        text: async () => 'OK'
      };
    };

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_4',
      to: 'user4@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      _testFetch: mockFetch as any,
      dryRun: true
    });

    assert(
      res.success === true &&
      res.simulated === true &&
      fetchCalled === false,
      '4. Usuário gratuito elegível sem envio real'
    );
  }

  // 5. Campanha já enviada
  {
    const db = new MockFirestore();

    db.setDoc('/users/user_5', {
      consents: { email: true },
      isPremium: false
    });

    db.setDoc('/users/user_5/campaign_history/camp_1', {
      status: 'SENT',
      updatedAt: new Date().toISOString()
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_5',
      to: 'user5@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'ALREADY_SENT',
      '5. Campanha já enviada'
    );
  }

  // 6. Campanha pendente
  {
    const db = new MockFirestore();

    db.setDoc('/users/user_6', {
      consents: { email: true },
      isPremium: false
    });

    db.setDoc('/users/user_6/campaign_history/camp_1', {
      status: 'PENDING',
      updatedAt: new Date().toISOString()
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_6',
      to: 'user6@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'ALREADY_PENDING',
      '6. Campanha pendente'
    );
  }

  // 7. Estado UNKNOWN
  {
    const db = new MockFirestore();

    db.setDoc('/users/user_7', {
      consents: { email: true },
      isPremium: false
    });

    db.setDoc('/users/user_7/campaign_history/camp_1', {
      status: 'UNKNOWN',
      updatedAt: new Date().toISOString()
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_7',
      to: 'user7@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'CAMPAIGN_STATE_UNKNOWN_REQUIRES_RECONCILIATION',
      '7. Estado UNKNOWN'
    );
  }

  // 8. Consentimento revogado
  {
    const db = new MockFirestore();

    db.setDoc('/users/user_8', {
      consents: { email: false },
      isPremium: false
    });

    const res = await sendCampaignEmailWithGuards({
      uid: 'user_8',
      to: 'user8@test.com',
      campaignId: 'camp_1',
      _testDb: db,
      dryRun: true
    });

    assert(
      res.success === false &&
      res.error === 'LGPD_CONSENT_REQUIRED',
      '8. Consentimento revogado'
    );
  }

  console.log('\n================================');
  console.log(`RESULTADO: ${passed} aprovados e ${failed} falhas`);
  console.log('================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runAllEightScenarios().catch(error => {
  console.error('Erro na bateria de testes:', error);
  process.exit(1);
});
