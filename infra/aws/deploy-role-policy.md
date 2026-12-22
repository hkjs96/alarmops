# 배포 역할 정책 초안 (GO-LIVE 4-1의 4번)

`deploy-central`과 `bus-allowlist` 워크플로가 OIDC로 맡는 **배포 역할**의 정책 초안이다. 사람이 읽고 검토한다. 이 문서의 JSON은 부트스트랩 스택 `infra/aws/central-bootstrap.yaml`이 그대로 만든다(5절). 문서와 템플릿이 같은지는 `infra/test/test_central_bootstrap.py`가 검사한다. 에이전트는 AWS 명령을 실행하지 않는다.

- 대상 계정: 중앙 AWS 계정. 리전: 서울(`ap-northeast-2`). Control Tower 조직 계정이든 일반 계정이든 같은 정책이 동작해야 한다(D-58). 이 문서는 Organizations·CT 기능(`aws:PrincipalOrgID` 등)을 전제하지 않는다.
- 자리표시자: `<ACCOUNT_ID>`는 중앙 계정 12자리 숫자, `<REGION>`은 `ap-northeast-2`, `<PARTITION>`은 `aws`(일반 상용 파티션)로 바꾼다. 이 문서에는 실제 값을 쓰지 않는다. 템플릿 쪽은 `${AWS::AccountId}`·`${AWS::Region}`·`${AWS::Partition}`을 쓴다.
- 근거: `infra/aws/README.md`의 "실행과 사람이 하는 일", `infra/aws/central.yaml`, `infra/aws/central-bus.yaml`, `.github/workflows/deploy-central.yml`, `.github/workflows/bus-allowlist.yml`.
- 이름은 아래처럼 정한다. 다른 이름을 쓰면 JSON의 해당 ARN도 같이 바꾼다.

| 대상 | 이름 | 비고 |
|---|---|---|
| 배포 역할 | `AlarmOpsDeployCentral` | `AlarmOpsCentral-*`·`alarmops-central-*`·`AlarmOps-*`에 걸리지 않게 일부러 다르게 지었다. 배포 역할이 자기 자신을 고칠 수 없어야 한다 |
| 버스 허용 목록 역할 | `AlarmOpsDeployBus` | `bus-allowlist` 전용. `AlarmOpsCentral-*`·`alarmops-central-*`·`AlarmOps-*`에 걸리지 않는다. 신뢰 `sub`는 `environment:central-bus`. 관리형 정책 `AlarmOpsDeployBus`(아래 3-1) |
| SAM 아티팩트 버킷 | `alarmops-central-artifacts-<ACCOUNT_ID>` | 배포 코드 zip을 올리는 고정 버킷. 부트스트랩 스택이 만든다(이미 있으면 이름을 파라미터로 넘긴다). GitHub `central` 환경 변수 `SAM_ARTIFACT_BUCKET` |
| 부트스트랩 스택 | `alarmops-central-bootstrap` | 위 경계 정책·두 역할·OIDC 공급자 두 개·버킷을 만드는 스택. 배포 역할이 고칠 수 없다(5-5) |
| 권한 경계 정책 | `AlarmOpsCentral-RoleBoundary` | 배포 역할이 만드는 모든 역할에 붙는다 |
| 권한 정책 | `AlarmOpsDeployCentral-Cfn`, `-Iam`, `-Services` | 배포 역할에 붙는 **고객 관리형 정책** 3개(3절). 버스 역할은 `AlarmOpsDeployBus` 1개 |

## 먼저 알아 둘 것 (막히는 곳)

1. **템플릿과 워크플로 변경이 먼저 머지돼야 한다.**
   - 이 문서의 권한 정책은 `iam:CreateRole`에 경계 조건을 건다. 템플릿이 역할에 경계를 붙이지 않으면 첫 배포가 `CreateRole` 거부로 실패한다.
   - 별도 브랜치 `agent/central-boundary-template`가 `central.yaml`에 `PermissionsBoundary`(세 역할과 `Globals.Function`)를 넣고, `deploy-central`을 `--s3-bucket "$SAM_ARTIFACT_BUCKET"`으로, `bus-allowlist`를 `central-bus` 환경으로 바꾼다.
   - **머지 순서: 그 PR을 먼저 머지하고, 그 다음에 첫 `plan`을 돌린다.**
   - 스택이 이미 있는 채로 경계를 붙이면 CloudFormation이 `iam:PutRolePermissionsBoundary`를 부른다. 그래서 권한 정책에 그 경계 ARN 조건의 허용(`IamPutBoundaryOnlyOurs`)을 넣었다.
2. **관리형 정책 3개로 나눈 이유(ISMS-P 감사: 버전 이력·독립 검토, 6,144자 한도).** 관리형 정책은 버전 이력이 남고 IAM 콘솔에서 따로 조회·검토할 수 있다. 권한 정책은 공백을 빼고 약 8,900자(기본 이름 기준)라 관리형 정책 한도(6,144자) 하나에 들어가지 않는다. 그래서 의미 단위로 **관리형 정책 3개**(`-Cfn` 약 1,400자, `-Iam` 약 4,000자, `-Services` 약 3,500자)로 나눈다. 역할에는 관리형 정책을 최대 10개 붙일 수 있어 여유가 있다. 신뢰 정책 변경용 임시 인라인 정책(4절, `DateLessThan` 조건 포함 약 400자)은 그대로 인라인이고 역할당 인라인 합계 한도(10,240자) 안이다. 테스트가 CloudFormation이 값을 풀어 쓴 뒤의 길이를 정책마다 세어 6,144자 이내인지 확인한다.
3. SAM 아티팩트 버킷은 `--resolve-s3` 대신 고정 버킷을 쓴다. 이렇게 하면 `aws-sam-cli-managed-default` 스택·버킷 생성 권한과 와일드카드 버킷 권한이 필요 없다. 부트스트랩 스택이 만든다(5절).
4. 첫 배포가 실패해 스택이 `ROLLBACK_COMPLETE`가 되면 **사람이** 콘솔에서 스택을 지운다. 배포 역할에는 `DeleteStack`이 없다. 지운 뒤 `plan`을 다시 돌린다.
5. 중앙 계정은 `AlarmOps` 전용이라고 가정한다. PoC는 D-57에 따라 공유 테스트 계정일 수 있다. 그 경우 `ApiGatewayHttpApi`의 `/apis/*` 와일드카드가 같은 계정의 다른 HTTP API까지 열어 주는 위험이 있다(생성 전에는 API ID를 몰라 이름으로 줄일 수 없다). 다른 워크로드가 없는 계정에서만 쓴다.

## 0. 사람 사전 확인 체크리스트

시작 전에 중앙 계정 관리자 세션(SSO·MFA)에서 확인한다.

- [ ] IAM에서 정책·역할을 만들 수 있다(IAM → 정책 → 정책 생성 화면이 열린다).
- [ ] 이 계정에 걸린 SCP나 회사의 권한 경계 요구가 없다. 있으면 `CreateRole`에 회사 경계를 붙이라는 규칙과 이 문서의 경계가 겹치므로 먼저 보안 담당과 정한다. (AWS Organizations → 정책 또는 보안 담당에게 확인)
- [ ] 이 계정에서 `token.actions.githubusercontent.com`을 신뢰하는 **다른 역할**의 `sub`가 넓지 않다.
  - IAM → 역할 목록에서 "신뢰할 수 있는 엔터티" 열에 `Identity Provider: token.actions.githubusercontent.com`이 보이는 역할을 모두 연다.
  - 각 역할의 신뢰 관계에서 `sub`가 `*`나 `repo:hkjs96/*`처럼 넓으면, 이 저장소의 다른 워크플로·포크가 그 역할을 맡을 수 있다. 좁히거나 보안 담당과 정한다.
- [ ] GitHub 저장소 관리자 권한이 있다(환경 `central`, `central-bus` 만들기).

## 1. 신뢰 정책

배포 역할(`AlarmOpsDeployCentral`)용이다. GO-LIVE 4-1의 4번과 같다. `sub`는 정확히 일치만 쓴다(와일드카드 금지).

`<GITHUB_REPO_SUBJECT>`는 GitHub가 토큰에 넣는 형식 그대로다. 소유자와 저장소에 불변 ID가 붙은 `owner@소유자ID/repo@저장소ID`이다(이 저장소: `hkjs96@75015048/alarmops@1451138684`). 저장소 이름이 바뀌거나 같은 이름으로 다시 만들어져도 다른 저장소가 이 역할을 맡지 못한다. 실제 값은 CloudTrail의 `AssumeRoleWithWebIdentity` 이벤트 `userIdentity.userName`에서 확인한다. 이름만 쓴 옛 형식(`owner/repo`)은 GitHub가 불변 ID 형식을 보내면 거부된다.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:<PARTITION>:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:<GITHUB_REPO_SUBJECT>:environment:central"
        }
      }
    }
  ]
}
```

## 2. 권한 경계 정책 (`AlarmOpsCentral-RoleBoundary`)

배포 역할이 만드는 역할이 가질 수 있는 권한의 **상한**이다. 이 안에 없는 권한은 역할 정책에 적어도 효력이 없다.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "Sqs",
      "Effect": "Allow",
      "Action": [
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes",
        "sqs:ChangeMessageVisibility"
      ],
      "Resource": "arn:<PARTITION>:sqs:<REGION>:<ACCOUNT_ID>:alarmops-*"
    },
    {
      "Sid": "SecretsManagerRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:<PARTITION>:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:alarmops/central/*"
    },
    {
      "Sid": "Logs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": [
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-*",
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-*:*"
      ]
    },
    {
      "Sid": "AssumeCustomerRoles",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:<PARTITION>:iam::*:role/AlarmOps-*",
      "Condition": {
        "Null": {
          "sts:ExternalId": "false"
        }
      }
    },
    {
      "Sid": "AssumeRemediatorCaller",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-RemediatorCaller"
    },
    {
      "Sid": "NeverAssumeCustomerRemediatorExceptCaller",
      "Effect": "Deny",
      "Action": "sts:AssumeRole",
      "Resource": "arn:<PARTITION>:iam::*:role/AlarmOps-Remediator",
      "Condition": {
        "ArnNotEquals": {
          "aws:PrincipalArn": "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-RemediatorCaller"
        }
      }
    },
    {
      "Sid": "SesSendEmail",
      "Effect": "Allow",
      "Action": "ses:SendEmail",
      "Resource": "arn:<PARTITION>:ses:<REGION>:<ACCOUNT_ID>:identity/*"
    },
    {
      "Sid": "InvokeBusAllowlist",
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:function:alarmops-bus-allowlist"
    }
  ]
}
```

- 경계의 `InvokeBusAllowlist`는 버스 허용 목록 함수(3-3) 하나만 부를 수 있는 상한이다(D-68). 실제 허용은 `central.yaml`이 엔진 역할 인라인 정책에 같은 함수 ARN 하나로 만든다. 함수 역할 `AlarmOpsBusAllowlist` 자체는 경계를 쓰지 않는다(3-3).
- 경계의 `AssumeRemediatorCaller`는 상한일 뿐이다. 실제 허용은 `central.yaml`이 엔진 역할 인라인 정책에 `RemediationEnabled`일 때만 만든다.

### 템플릿과 대조한 결과

| 만드는 역할 | 실제로 쓰는 권한 | 경계 안에 있나 |
|---|---|---|
| `AlarmOpsCentral-Engine` (엔진 Lambda 실행 역할) | 명령 큐 Receive/Delete/GetQueueAttributes/ChangeMessageVisibility, 엔진 DB 비밀 `GetSecretValue`, 자기 로그 그룹 `CreateLogStream`/`PutLogEvents`, `sts:AssumeRole`(고객 `AlarmOps-*`, ExternalId 필수), 선택 `AlarmOpsCentral-RemediatorCaller`, 버스 허용 목록 함수 `lambda:InvokeFunction`(함수 하나, D-68) | 예 |
| `AlarmOpsCentral-RemediatorCaller` | 고객 `AlarmOps-Remediator` `sts:AssumeRole`(ExternalId 필수) | 예(`AlarmOps-*`) |
| `AlarmOpsCentral-VercelConsole` | 명령 큐 `SendMessage`, Slack 봇 토큰 비밀 `GetSecretValue`(비밀 하나, D-66 보충), 선택 `ses:SendEmail`(신원 하나, 보낸 주소 조건) | 예 |
| 감시자 SAM 함수 역할 (`alarmops-central-MonitorWatcherFunctionRole-…`, #39) | 감시자 DB 비밀과 Slack 봇 토큰 비밀 `GetSecretValue`(ARN 둘), 선택 `ses:SendEmail`(신원 하나, 보낸 주소 조건), SAM 기본 실행 정책(로그) | 예. 경계·배포 역할 확장 불필요: 함수 역할 이름이 기존 `role/alarmops-central-*FunctionRole-*` 패턴에 맞고, 기본 버스 규칙은 `rule/alarmops-sync-*` 범위의 `alarmops-sync-monitor-watcher`로 지었으며, `lambda:AddPermission`·`cloudwatch:PutMetricAlarm`은 이미 있다. `lambda:*FunctionEventInvokeConfig`는 넣지 않았으므로 비동기 재시도는 기본값 |
| SAM 함수 역할 3개 (`alarmops-central-…FunctionRole-…`) | 알림 큐 `SendMessage`, 수집 DB 비밀 `GetSecretValue`, 로그. 소비자는 SQS 이벤트 소스라 SAM이 붙이는 `AWSLambdaSQSQueueExecutionRole`(Receive/Delete/GetQueueAttributes)와 `AWSLambdaBasicExecutionRole`(로그) | 예 |

### GO-LIVE 목록과 다른 점 (틈)

- GO-LIVE는 경계에 sqs, secretsmanager, logs, events, lambda, `sts:AssumeRole`, `ses:SendEmail`을 넣으라고 한다. 템플릿을 보면 **만드는 역할 중 `events:*`를 쓰는 것은 없고, `lambda:*`는 버스 허용 목록 함수 호출 하나(`lambda:InvokeFunction`)뿐이다.** 규칙은 EventBridge 서비스가 큐·함수 리소스 정책으로 호출하고, 역할 권한이 아니다. 그래서 최소 권한으로 **events를 뺐고 lambda는 그 함수 하나만 넣었다.** 나중에 역할에 다른 권한을 넣게 되면 경계에도 같이 넣는다.
- 경계의 `secretsmanager`는 읽기(`GetSecretValue`)만 둔다. 쓰기는 사람이 한다.
- 리소스는 기본 이름(`ResourcePrefix=alarmops`, 비밀 이름 `alarmops/central/*`, Slack 봇 토큰 `alarmops/central/slack-bot-token`, 감시자 DB 비밀 기본 `alarmops/central/monitor-database-url`)을 가정한다. 파라미터로 이름을 바꾸면 경계와 권한 정책을 같이 고친다.
- `AWSLambdaBasicExecutionRole`은 로그를 `*`에 허용하지만 경계가 `/aws/lambda/alarmops-*` 로그 그룹으로 줄인다.

## 3. 권한 정책 (관리형 정책 3개, `AlarmOpsDeployCentral-Cfn`·`-Iam`·`-Services`)

배포 역할 `AlarmOpsDeployCentral`에 고객 관리형 정책 3개를 붙인다. 문장의 Sid는 나누기 전과 같다. 각 정책은 6,144자(공백 제외, 값을 풀어 쓴 뒤) 이내이고 `infra/test/test_central_bootstrap.py`가 크기를 검사한다. **Deny 문장은 모두 `-Iam` 정책에 있다.** 역할의 `ManagedPolicyArns`가 셋을 모두 붙이므로 Deny는 항상 함께 적용된다. 배포 역할은 이 정책들을 고칠 수 없다(`DenyBoundaryPolicyChange`가 새 버전 만들기·기본 버전 바꾸기·삭제를, `DenyDeployPolicyAttachment`가 붙이기·떼기를 막는다).

### 3a. `AlarmOpsDeployCentral-Cfn` (배포 오케스트레이션: CloudFormation, SAM 버킷, `iam:ListPolicies`)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CfnCentralStack",
      "Effect": "Allow",
      "Action": [
        "cloudformation:DescribeStacks",
        "cloudformation:DescribeStackEvents",
        "cloudformation:DescribeStackResources",
        "cloudformation:ListStackResources",
        "cloudformation:GetTemplate",
        "cloudformation:CreateChangeSet",
        "cloudformation:DescribeChangeSet",
        "cloudformation:ExecuteChangeSet",
        "cloudformation:DeleteChangeSet",
        "cloudformation:ListChangeSets",
        "cloudformation:GetTemplateSummary"
      ],
      "Resource": [
        "arn:<PARTITION>:cloudformation:<REGION>:<ACCOUNT_ID>:stack/alarmops-central/*",
        "arn:<PARTITION>:cloudformation:<REGION>:<ACCOUNT_ID>:changeSet/samcli-deploy*/*"
      ]
    },
    {
      "Sid": "CfnSamTransform",
      "Effect": "Allow",
      "Action": "cloudformation:CreateChangeSet",
      "Resource": "arn:<PARTITION>:cloudformation:<REGION>:aws:transform/Serverless-2016-10-31"
    },
    {
      "Sid": "CfnBusStackRead",
      "Effect": "Allow",
      "Action": "cloudformation:DescribeStacks",
      "Resource": "arn:<PARTITION>:cloudformation:<REGION>:<ACCOUNT_ID>:stack/alarmops-central-bus/*"
    },
    {
      "Sid": "SamValidateListPolicies",
      "Effect": "Allow",
      "Action": "iam:ListPolicies",
      "Resource": "*"
    },
    {
      "Sid": "SamBucketObjects",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject"
      ],
      "Resource": "arn:<PARTITION>:s3:::<SAM_ARTIFACT_BUCKET>/*"
    },
    {
      "Sid": "SamBucketList",
      "Effect": "Allow",
      "Action": [
        "s3:ListBucket",
        "s3:GetBucketLocation"
      ],
      "Resource": "arn:<PARTITION>:s3:::<SAM_ARTIFACT_BUCKET>"
    }
  ]
}
```

### 3b. `AlarmOpsDeployCentral-Iam` (역할 생성·경계·`PassRole`과 모든 Deny 문장)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "IamCreateRoleWithBoundary",
      "Effect": "Allow",
      "Action": "iam:CreateRole",
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*"
      ],
      "Condition": {
        "StringEquals": {
          "iam:PermissionsBoundary": "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary"
        }
      }
    },
    {
      "Sid": "IamRolePoliciesWithBoundary",
      "Effect": "Allow",
      "Action": [
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*"
      ],
      "Condition": {
        "StringEquals": {
          "iam:PermissionsBoundary": "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary"
        }
      }
    },
    {
      "Sid": "IamPutBoundaryOnlyOurs",
      "Effect": "Allow",
      "Action": "iam:PutRolePermissionsBoundary",
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*"
      ],
      "Condition": {
        "StringEquals": {
          "iam:PermissionsBoundary": "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary"
        }
      }
    },
    {
      "Sid": "IamChangeRoles",
      "Effect": "Allow",
      "Action": [
        "iam:UpdateRole",
        "iam:UpdateRoleDescription",
        "iam:TagRole",
        "iam:UntagRole",
        "iam:DeleteRole"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*"
      ]
    },
    {
      "Sid": "IamAttachLambdaManagedPolicies",
      "Effect": "Allow",
      "Action": [
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy"
      ],
      "Resource": "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*",
      "Condition": {
        "StringEquals": {
          "iam:PermissionsBoundary": "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary",
          "iam:PolicyARN": [
            "arn:<PARTITION>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
            "arn:<PARTITION>:iam::aws:policy/service-role/AWSLambdaSQSQueueExecutionRole"
          ]
        }
      }
    },
    {
      "Sid": "IamReadRoles",
      "Effect": "Allow",
      "Action": [
        "iam:GetRole",
        "iam:GetRolePolicy",
        "iam:ListRolePolicies",
        "iam:ListAttachedRolePolicies",
        "iam:ListRoleTags",
        "iam:ListInstanceProfilesForRole"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*"
      ]
    },
    {
      "Sid": "IamPassRoleToLambdaOnly",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-Engine",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/alarmops-central-*FunctionRole-*"
      ],
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "DenyBoundaryRemoval",
      "Effect": "Deny",
      "Action": "iam:DeleteRolePermissionsBoundary",
      "Resource": "*"
    },
    {
      "Sid": "DenyOtherBoundary",
      "Effect": "Deny",
      "Action": "iam:PutRolePermissionsBoundary",
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "iam:PermissionsBoundary": "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary"
        }
      }
    },
    {
      "Sid": "DenyBoundaryPolicyChange",
      "Effect": "Deny",
      "Action": [
        "iam:CreatePolicyVersion",
        "iam:DeletePolicy",
        "iam:DeletePolicyVersion",
        "iam:SetDefaultPolicyVersion"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsDeployCentral-*",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsDeployBus"
      ]
    },
    {
      "Sid": "DenyDeployPolicyAttachment",
      "Effect": "Deny",
      "Action": [
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:AttachUserPolicy",
        "iam:DetachUserPolicy",
        "iam:AttachGroupPolicy",
        "iam:DetachGroupPolicy"
      ],
      "Resource": "*",
      "Condition": {
        "ArnLike": {
          "iam:PolicyARN": [
            "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary",
            "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsDeployCentral-*",
            "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsDeployBus"
          ]
        }
      }
    },
    {
      "Sid": "DenyForceDeleteSecret",
      "Effect": "Deny",
      "Action": "secretsmanager:DeleteSecret",
      "Resource": "*",
      "Condition": {
        "Bool": {
          "secretsmanager:ForceDeleteWithoutRecovery": "true"
        }
      }
    },
    {
      "Sid": "DenySecretValues",
      "Effect": "Deny",
      "Action": [
        "secretsmanager:GetSecretValue",
        "secretsmanager:PutSecretValue"
      ],
      "Resource": "*"
    },
    {
      "Sid": "DenyPivotAndQueueData",
      "Effect": "Deny",
      "Action": [
        "sts:AssumeRole",
        "sts:TagSession",
        "sts:SetSourceIdentity",
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:PurgeQueue",
        "sqs:StartMessageMoveTask"
      ],
      "Resource": "*"
    },
    {
      "Sid": "DenyBusAllowlistAnchor",
      "Effect": "Deny",
      "Action": [
        "iam:*",
        "lambda:*",
        "logs:*"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsBusAllowlist",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsBusAllowlist",
        "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:function:alarmops-bus-allowlist",
        "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:function:alarmops-bus-allowlist:*",
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-bus-allowlist",
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-bus-allowlist:*"
      ]
    },
    {
      "Sid": "DenyTrustAnchorRoles",
      "Effect": "Deny",
      "Action": [
        "iam:UpdateRole",
        "iam:UpdateRoleDescription",
        "iam:DeleteRole",
        "iam:PutRolePolicy",
        "iam:DeleteRolePolicy",
        "iam:AttachRolePolicy",
        "iam:DetachRolePolicy",
        "iam:UpdateAssumeRolePolicy",
        "iam:PutRolePermissionsBoundary",
        "iam:DeleteRolePermissionsBoundary",
        "iam:TagRole",
        "iam:UntagRole"
      ],
      "Resource": [
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-Engine",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-RemediatorCaller",
        "arn:<PARTITION>:iam::<ACCOUNT_ID>:role/AlarmOpsCentral-VercelConsole"
      ]
    }
  ]
}
```

### 3c. `AlarmOpsDeployCentral-Services` (Lambda, SQS, Events, Logs, Secrets Manager(값 제외), CloudWatch, API Gateway)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "LambdaFunctions",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateFunction",
        "lambda:DeleteFunction",
        "lambda:GetFunction",
        "lambda:GetFunctionConfiguration",
        "lambda:UpdateFunctionCode",
        "lambda:UpdateFunctionConfiguration",
        "lambda:PutFunctionConcurrency",
        "lambda:DeleteFunctionConcurrency",
        "lambda:GetFunctionConcurrency",
        "lambda:AddPermission",
        "lambda:RemovePermission",
        "lambda:GetPolicy",
        "lambda:TagResource",
        "lambda:UntagResource",
        "lambda:ListTags"
      ],
      "Resource": "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:function:alarmops-*"
    },
    {
      "Sid": "LambdaEventSourceMappingsCreateUpdate",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateEventSourceMapping",
        "lambda:UpdateEventSourceMapping"
      ],
      "Resource": "*",
      "Condition": {
        "ArnLike": {
          "lambda:FunctionArn": "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:function:alarmops-*"
        }
      }
    },
    {
      "Sid": "LambdaEventSourceMappingsDeleteGet",
      "Effect": "Allow",
      "Action": [
        "lambda:DeleteEventSourceMapping",
        "lambda:GetEventSourceMapping"
      ],
      "Resource": "*"
    },
    {
      "Sid": "LambdaEventSourceMappingsTags",
      "Effect": "Allow",
      "Action": [
        "lambda:TagResource",
        "lambda:UntagResource",
        "lambda:ListTags"
      ],
      "Resource": "arn:<PARTITION>:lambda:<REGION>:<ACCOUNT_ID>:event-source-mapping:*"
    },
    {
      "Sid": "Sqs",
      "Effect": "Allow",
      "Action": [
        "sqs:CreateQueue",
        "sqs:DeleteQueue",
        "sqs:SetQueueAttributes",
        "sqs:GetQueueAttributes",
        "sqs:GetQueueUrl",
        "sqs:TagQueue",
        "sqs:UntagQueue",
        "sqs:ListQueueTags"
      ],
      "Resource": "arn:<PARTITION>:sqs:<REGION>:<ACCOUNT_ID>:alarmops-*"
    },
    {
      "Sid": "EventsRulesOnCentralBus",
      "Effect": "Allow",
      "Action": [
        "events:PutRule",
        "events:DeleteRule",
        "events:DescribeRule",
        "events:PutTargets",
        "events:RemoveTargets",
        "events:ListTargetsByRule",
        "events:TagResource",
        "events:UntagResource",
        "events:ListTagsForResource"
      ],
      "Resource": [
        "arn:<PARTITION>:events:<REGION>:<ACCOUNT_ID>:rule/alarmops-central/alarmops-*",
        "arn:<PARTITION>:events:<REGION>:<ACCOUNT_ID>:rule/alarmops-sync-*"
      ]
    },
    {
      "Sid": "EventsCentralBusRead",
      "Effect": "Allow",
      "Action": "events:DescribeEventBus",
      "Resource": "arn:<PARTITION>:events:<REGION>:<ACCOUNT_ID>:event-bus/alarmops-central"
    },
    {
      "Sid": "LogGroups",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:DeleteLogGroup",
        "logs:PutRetentionPolicy",
        "logs:DeleteRetentionPolicy",
        "logs:TagResource",
        "logs:UntagResource",
        "logs:ListTagsForResource",
        "logs:ListTagsLogGroup"
      ],
      "Resource": [
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-*",
        "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-*:*"
      ]
    },
    {
      "Sid": "LogsDescribe",
      "Effect": "Allow",
      "Action": "logs:DescribeLogGroups",
      "Resource": "*"
    },
    {
      "Sid": "SecretsManagerSecretsNoValues",
      "Effect": "Allow",
      "Action": [
        "secretsmanager:CreateSecret",
        "secretsmanager:DeleteSecret",
        "secretsmanager:DescribeSecret",
        "secretsmanager:TagResource",
        "secretsmanager:UntagResource",
        "secretsmanager:GetResourcePolicy"
      ],
      "Resource": "arn:<PARTITION>:secretsmanager:<REGION>:<ACCOUNT_ID>:secret:alarmops/central/*"
    },
    {
      "Sid": "CloudWatchAlarms",
      "Effect": "Allow",
      "Action": [
        "cloudwatch:PutMetricAlarm",
        "cloudwatch:DeleteAlarms",
        "cloudwatch:TagResource",
        "cloudwatch:UntagResource",
        "cloudwatch:ListTagsForResource"
      ],
      "Resource": "arn:<PARTITION>:cloudwatch:<REGION>:<ACCOUNT_ID>:alarm:alarmops-*"
    },
    {
      "Sid": "CloudWatchDescribe",
      "Effect": "Allow",
      "Action": "cloudwatch:DescribeAlarms",
      "Resource": "*"
    },
    {
      "Sid": "ApiGatewayHttpApi",
      "Effect": "Allow",
      "Action": [
        "apigateway:GET",
        "apigateway:POST",
        "apigateway:PUT",
        "apigateway:PATCH",
        "apigateway:DELETE",
        "apigateway:TagResource",
        "apigateway:UntagResource"
      ],
      "Resource": [
        "arn:<PARTITION>:apigateway:<REGION>::/apis",
        "arn:<PARTITION>:apigateway:<REGION>::/apis/*",
        "arn:<PARTITION>:apigateway:<REGION>::/tags/*"
      ]
    }
  ]
}
```

- `EventsRulesOnCentralBus`의 두 번째 Resource `rule/alarmops-sync-*`는 #123 주기 동기화 스케줄 규칙(기본 버스)과 #39 감시자 1분 규칙 `alarmops-sync-monitor-watcher`용이다(범위를 좁히면 감시자 규칙이 깨진다). 스케줄 규칙은 기본 버스에만 만들 수 있어 중앙 버스 경로로는 부족하고, 범위는 `alarmops-sync-` 접두 규칙뿐이다.

### 문장별 요약

| Sid | 허용·거부 | 범위 |
|---|---|---|
| `CfnCentralStack` | 스택 조회·변경 세트 만들기/실행/삭제·`GetTemplate` | 스택 `alarmops-central`, 변경 세트 `samcli-deploy*` |
| `CfnSamTransform` | `CreateChangeSet` | 변환 `Serverless-2016-10-31` |
| `CfnBusStackRead` | `DescribeStacks` | 스택 `alarmops-central-bus`(수정은 `AlarmOpsDeployBus`) |
| `SamValidateListPolicies` | `iam:ListPolicies` | `*`(조회만. `sam validate`가 관리형 정책 목록을 읽는다. 필요 없다고 확인되면 뺀다) |
| `SamBucketObjects` / `SamBucketList` | 객체 쓰기·읽기, 버킷 목록 | 고정 버킷 `<SAM_ARTIFACT_BUCKET>`(JSON의 값을 만든 버킷 이름으로 바꾼다) |
| `IamCreateRoleWithBoundary` | `iam:CreateRole` | `AlarmOpsCentral-*`, `alarmops-central-*`. 경계 정책을 붙일 때만 |
| `IamRolePoliciesWithBoundary` | `PutRolePolicy`/`DeleteRolePolicy` | 같은 역할. 경계가 붙은 역할만 |
| `IamChangeRoles` | 설명·태그·삭제 | 같은 역할(이 동작들은 경계 조건 키를 지원하지 않는다). **신뢰 정책 변경(`UpdateAssumeRolePolicy`)은 상시 권한에 없다**(4장). 단 `AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole` 세 역할은 `DenyTrustAnchorRoles`가 모든 변경을 거부한다(허용은 그대로, Deny가 이긴다. 부트스트랩 갱신(H0)으로 이 Deny가 계정에 들어간 뒤부터) |
| `IamAttachLambdaManagedPolicies` | `AttachRolePolicy`/`DetachRolePolicy` | `alarmops-central-*`, 경계가 붙은 역할, 정책은 `AWSLambdaBasicExecutionRole`·`AWSLambdaSQSQueueExecutionRole` 둘뿐 |
| `IamReadRoles` | 역할 조회 | 같은 역할 |
| `IamPutBoundaryOnlyOurs` | `PutRolePermissionsBoundary` | 같은 역할, 경계가 `AlarmOpsCentral-RoleBoundary`일 때만(기존 스택에 경계를 붙일 때) |
| `IamPassRoleToLambdaOnly` | `iam:PassRole` | `AlarmOpsCentral-Engine`, `alarmops-central-*FunctionRole-*`, `iam:PassedToService=lambda.amazonaws.com`일 때만 |
| `LambdaFunctions` | 함수 생성·코드/설정 변경·예약 동시성·권한·태그 | `alarmops-*` 함수 |
| `LambdaEventSourceMappingsCreateUpdate` | 매핑 생성·수정 | `lambda:FunctionArn`이 `alarmops-*` 함수일 때만 |
| `LambdaEventSourceMappingsDeleteGet` | 매핑 삭제·조회 | `*`(매핑 ARN이 UUID라 이름으로 줄일 수 없다) |
| `LambdaEventSourceMappingsTags` | 매핑 태그·`ListTags` | 이벤트 소스 매핑 ARN |
| `Sqs` | 큐 생성·삭제·속성(정책 포함)·태그 | `alarmops-*` 큐 |
| `EventsRulesOnCentralBus` | 규칙·대상·태그 | 버스 `alarmops-central`의 `alarmops-*` 규칙 |
| `EventsCentralBusRead` | `DescribeEventBus` | 버스 `alarmops-central` |
| `LogGroups` / `LogsDescribe` | 로그 그룹 생성·보존 기간·태그 / 목록 조회 | `/aws/lambda/alarmops-*` / `*` |
| `SecretsManagerSecretsNoValues` | 비밀 **껍데기** 생성·삭제·조회·태그 | `alarmops/central/*`. 읽기·PutSecretValue 거부, UpdateSecret 미허용 |
| `CloudWatchAlarms` / `CloudWatchDescribe` | 알람 생성·삭제·태그 / 조회 | `alarmops-*` 알람 / `*` |
| `ApiGatewayHttpApi` | HTTP API(v2) 생성·변경 | `/apis`, `/apis/*`, `/tags/*`(생성 전에는 ID를 몰라 이름으로 줄일 수 없다) |
| `DenyBoundaryRemoval` | Deny `DeleteRolePermissionsBoundary` | `*` |
| `DenyOtherBoundary` | Deny `PutRolePermissionsBoundary` | 경계가 `AlarmOpsCentral-RoleBoundary`가 아닐 때 |
| `DenyBoundaryPolicyChange` | Deny 정책 새 버전·기본 버전 변경·삭제 | 경계 정책, 배포 관리형 정책 `AlarmOpsDeployCentral-*`·`AlarmOpsDeployBus` |
| `DenyDeployPolicyAttachment` | Deny 정책 붙이기·떼기(역할·사용자·그룹) | `iam:PolicyARN`이 경계 정책·배포 관리형 정책일 때. `IamAttachLambdaManagedPolicies`의 허용 조건(Lambda 정책 2개)은 그대로다 |
| `DenyPivotAndQueueData` | Deny 역할 맡기·세션 태그·SQS 메시지 동작 | `*`(위 3-2) |
| `DenyBusAllowlistAnchor` | Deny `iam:*`·`lambda:*`·`logs:*`(조건 없음) | 버스 허용 목록의 역할·관리형 정책·함수(`:*` 포함)·로그 그룹(`:*` 포함) 정확한 ARN 6개(3-3) |
| `DenyTrustAnchorRoles`(D-67) | Deny `UpdateRole`·`UpdateRoleDescription`·`DeleteRole`·`PutRolePolicy`·`DeleteRolePolicy`·`AttachRolePolicy`·`DetachRolePolicy`·`UpdateAssumeRolePolicy`·`Put/DeleteRolePermissionsBoundary`·`TagRole`·`UntagRole`(조건 없음) | 고객이 신뢰하는 중앙 역할 `AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole` 정확한 ARN 3개. 조회와 `PassRole`은 막지 않는다. 부트스트랩 갱신(H0) 뒤부터 적용된다 |
| `DenyForceDeleteSecret` | Deny `DeleteSecret` | `ForceDeleteWithoutRecovery=true`일 때 |
| `DenySecretValues` | Deny `GetSecretValue`/`PutSecretValue` | `*`(배포 역할은 비밀 값을 읽거나 쓰지 못한다) |

남는 위험(매핑): 삭제·조회가 `*`라 같은 계정의 다른 Lambda 이벤트 소스 매핑을 지울 수 있다. 계정에 다른 워크로드가 없다는 전제(위 5번)에서만 받아들인다.

넣지 않은 것: 역할 신뢰 정책 변경(상시), 고객 계정 권한, `sts:AssumeRole`, IAM 사용자·그룹·정책 생성, `AlarmOpsCentral-*`·`alarmops-central-*` 밖의 역할 변경, 배포 역할 자신의 변경, S3 버킷 삭제, SQS 메시지 읽기·쓰기.

### 3-1. 버스 허용 목록 역할 (`AlarmOpsDeployBus`)

`bus-allowlist`만 쓰는 별도 역할이다. 신뢰 정책은 `sub`만 다르다(`environment:central-bus`). 이렇게 하면 `central` 환경(배포)으로는 이 역할을 맡지 못하고, `central-bus` 환경(승인자 한 명)으로는 배포 역할을 맡지 못한다.

신뢰 정책:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:<PARTITION>:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:<GITHUB_REPO_SUBJECT>:environment:central-bus"
        }
      }
    }
  ]
}
```

관리형 정책 `AlarmOpsDeployBus`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CfnBusStack",
      "Effect": "Allow",
      "Action": [
        "cloudformation:DescribeStacks",
        "cloudformation:UpdateStack",
        "cloudformation:DescribeStackEvents"
      ],
      "Resource": "arn:<PARTITION>:cloudformation:<REGION>:<ACCOUNT_ID>:stack/alarmops-central-bus/*"
    },
    {
      "Sid": "EventsCentralBus",
      "Effect": "Allow",
      "Action": [
        "events:DescribeEventBus",
        "events:PutPermission",
        "events:RemovePermission"
      ],
      "Resource": "arn:<PARTITION>:events:<REGION>:<ACCOUNT_ID>:event-bus/alarmops-central"
    }
  ]
}
```

- 버스 스택은 이벤트 버스 하나뿐이다(`central-bus.yaml`, D-68). 허용 목록 문장 `acct-<12자리>`는 스택 밖에서 `PutPermission`/`RemovePermission`으로 관리한다. 이 역할의 `UpdateStack` 권한과 `bus-allowlist`의 옛 `update-stack` 경로는 이번에 정리하지 않았다(후속 정리, 이슈 #327 남는 위험 8). 버스 만들기·삭제 권한은 없다.
- `UpdateStack --use-previous-template`이 `cloudformation:GetTemplate`을 더 요구할 수 있다. 첫 실행에서 거부되면 그 동작만 이 스택에 더한다(확인 못 함).
- 중앙 배포 역할에는 버스 스택 `DescribeStacks`와 `events:DescribeEventBus`만 남겼다. 버스 허용 목록은 배포 역할로 바꿀 수 없다.

### 3-2. 막은 우회 경로 (Deny 설명)

- `DenyPivotAndQueueData`: `sts:AssumeRole`·`TagSession`·`SetSourceIdentity`와 SQS 메시지 동작(`SendMessage`, `ReceiveMessage`, `DeleteMessage`, `PurgeQueue`, `StartMessageMoveTask`)을 `*`에 거부한다. `CreateRole`과 신뢰 정책 변경 권한이 있으면 배포 역할이 **자기를 신뢰하는 역할**을 만들거나 기존 역할의 신뢰를 바꾼 뒤 그 역할을 맡아 비밀을 읽거나 고객 역할에 닿을 수 있다. 명시적 Deny는 신뢰 정책 기반 허용보다 이긴다. 그래서 배포 역할 세션으로는 어떤 역할도 맡지 못한다. 배포 역할이 만든 역할은 CloudFormation이 아니라 서비스(Lambda, Vercel)가 맡는다.
  - **남는 경로(위험 수용).** 배포 역할이 만든 역할을 **외부**에서 맡는 경로는 막지 못한다. 외부 OIDC 공급자(`AssumeRoleWithWebIdentity`)나 외부 계정이 그 역할의 신뢰 정책에 들어 있으면, 배포 역할 세션 밖에서 맡을 수 있다. IAM은 `CreateRole`·`UpdateAssumeRolePolicy`가 쓰는 신뢰 정책의 **내용을 조건으로 제한하지 못하기** 때문이다(권한 경계는 만든 역할의 권한 상한만 건다).
  - 이 위험은 D-57에서 수용했다(사용자 결정).
  - 보완책 세 가지: (1) CloudTrail 알림 규칙(4-2절), (2) plan 승인 전 신뢰 정책·큐 정책 본문 확인(4-1절), (3) 임시 권한 폐지: `iam:UpdateAssumeRolePolicy`의 상시·임시 허용이 없다(4절). 기존 역할의 신뢰 정책은 배포 역할로 바꿀 수 없지만, 새 역할 생성(`CreateRole`)으로 임의 신뢰를 만드는 경로, 그리고 비앵커 `AlarmOpsCentral-*`·`alarmops-central-*` 역할을 `IamChangeRoles`의 `DeleteRole`로 지우고 `CreateRole`로 다시 만드는 경로(사실상 신뢰를 바꾼다)는 D-57 수용 위험으로 남고 (1)·(2)가 이를 본다. 새 역할의 권한 상한은 권한 경계다. 고객이 신뢰하는 세 역할은 `DenyTrustAnchorRoles`로 변경 자체가 막힌다.
- `DenyForceDeleteSecret`: 비밀을 복구 기간 없이 지우는 삭제(`ForceDeleteWithoutRecovery=true`)를 거부한다. `UpdateSecret`은 허용하지 않는다. 템플릿의 비밀에는 이름·설명뿐이라 필요 없고, 바꿀 일은 사람이 한다.
- `DenySecretValues`: 비밀 값 읽기·쓰기 거부.
- 경계 쪽 `NeverAssumeCustomerRemediatorExceptCaller`: 만든 역할 중 `AlarmOpsCentral-RemediatorCaller` 말고는 고객 `AlarmOps-Remediator`를 맡지 못한다.
- `DenyBusAllowlistAnchor`(D-68): 버스 허용 목록 함수를 지키는 신뢰 앵커다. 함수 코드를 바꿀 수 있으면 버스 정책 쓰기 권한을 쥔 코드를 바꾸는 셈이다. 그래서 전용 역할·관리형 정책·함수·로그 그룹을 `central-bootstrap.yaml`에 두고(`central.yaml`이 아니다), 배포 역할에 이 4가지에 대한 `iam:*`·`lambda:*`·`logs:*`를 **조건 없이** 거부한다. 조건과 `CalledVia` 예외가 없어 CloudFormation 경로로도 바꿀 수 없다. 역할 이름 `AlarmOpsBusAllowlist`는 `AlarmOpsCentral-*`·`alarmops-central-*`에 안 걸려 IAM 허용에도 닿지 않는다(이중 장치). 함수 이름과 로그 그룹은 `LambdaFunctions`·`LogGroups`의 `alarmops-*` 허용에 걸리므로 이 Deny로만 지킨다. `PassRole` 허용은 넓히지 않았다.
- `DenyTrustAnchorRoles`(D-67, #135): 고객 계정이 신뢰하는 중앙 역할 3개(`AlarmOpsCentral-Engine`, `-RemediatorCaller`, `-VercelConsole`)의 신뢰 정책·인라인 정책·정책 붙이기·경계·삭제·설명·태그 변경을 정확한 ARN 3개(와일드카드 없음)에 **조건 없이** 거부한다. 이 역할들은 `IamCreateRoleWithBoundary`·`IamChangeRoles` 등의 `AlarmOpsCentral-*` 허용에 걸리므로 방어는 이 Deny 하나뿐이다(허용을 줄이지 않는 것은 12/3 사용자 결정). 배포 역할은 자기 정책을 고칠 수 없어 이 Deny는 bootstrap 사람 갱신으로만 바뀐다. 조회(`GetRole`, `IamReadRoles`)와 `PassRole`(`AlarmOpsCentral-Engine`만 허용)은 거부 대상이 아니다. **같은 접두의 다른 `AlarmOpsCentral-*` 역할은 여전히 만들고 고칠 수 있다(수용한 위험).** 이 Deny가 적용된(부트스트랩 갱신(H0) 뒤부터) 뒤에는 이 세 역할을 배포 역할로 바꿀 수 없다(명시적 Deny가 이긴다). 바꾸는 길은 4장의 bootstrap 갱신뿐이다.
- `PassRole`은 `AlarmOpsCentral-Engine`(`central-bootstrap.yaml`의 `CentralRole` 이름, #135 PR-3 뒤)과 `alarmops-central-*FunctionRole-*`(SAM 함수 역할)로 좁혔다. 나머지 두 역할은 Lambda에 넘기지 않는다.

### 3-3. 버스 허용 목록 함수 역할 (`AlarmOpsBusAllowlist`)

중앙 계정에 있는 전용 Lambda 함수 `alarmops-bus-allowlist`의 실행 역할이다(D-68). 역할·관리형 정책·로그 그룹·함수는 모두 `central-bootstrap.yaml`에 있고, 사람이 SSO와 콘솔로 갱신한다(파이프라인은 배포하지 않는다). 고객 연결 스택의 Reader가 이 역할 ARN을 신뢰한다(D-07 개정).

신뢰 정책(Lambda 서비스 하나, 같은 계정에서 온 호출만):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "lambda.amazonaws.com"
      },
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": {
          "aws:SourceAccount": "<ACCOUNT_ID>"
        }
      }
    }
  ]
}
```

관리형 정책 `AlarmOpsBusAllowlist`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EventsThisBus",
      "Effect": "Allow",
      "Action": [
        "events:DescribeEventBus",
        "events:PutPermission",
        "events:RemovePermission"
      ],
      "Resource": "arn:<PARTITION>:events:<REGION>:<ACCOUNT_ID>:event-bus/alarmops-central"
    },
    {
      "Sid": "AssumeCustomerReader",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:<PARTITION>:iam::*:role/AlarmOps-Reader",
      "Condition": {
        "Null": {
          "sts:ExternalId": "false"
        }
      }
    },
    {
      "Sid": "OwnLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:<PARTITION>:logs:<REGION>:<ACCOUNT_ID>:log-group:/aws/lambda/alarmops-bus-allowlist:*"
    }
  ]
}
```

- 이름 `AlarmOpsBusAllowlist`는 `AlarmOpsCentral-*`·`alarmops-central-*`가 아니라서 배포 역할의 IAM 허용에 걸리지 않고, `AlarmOps-*`가 아니라서 엔진의 `AssumeCustomerRoles`와 경계에도 걸리지 않는다. 엔진은 이 역할을 맡을 수 없다. 호출 권한만 있다(경계·엔진 정책의 `InvokeBusAllowlist`).
- 역할에 경계 정책과 인라인 정책은 없다(ISMS-P 감사는 관리형 정책 버전 이력으로 본다). `MaxSessionDuration` 3600초. 역할·관리형 정책·로그 그룹은 `DeletionPolicy`·`UpdateReplacePolicy` `Retain`이다. 역할을 지우고 다시 만들면 역할 ID가 바뀌어 모든 고객 Reader 신뢰가 끊기므로, 그렇게 되면 고객 스택을 한 번씩 갱신해야 한다.
- 함수가 하는 일: 고객 `AlarmOps-Reader`를 ExternalId로 맡아 계정 소유를 확인(자격 증명은 쓰지 않는다)한 뒤 버스 정책에 문장 `acct-<12자리>` 하나를 더한다. 해지는 그 문장만 지운다. Secrets Manager·SSM·S3·KMS 권한이 없다.
- 함수 코드는 `Code.ZipFile` 인라인(4,096자 이하)이다. 코드를 바꾸려면 사람이 부트스트랩 스택을 갱신한다(bus-function 알림 메일이 온다, 4-2).

## 4. 신뢰 정책 변경은 bootstrap 갱신만

배포 역할(`AlarmOpsDeployCentral`)에는 기존 역할의 신뢰 정책(`AssumeRolePolicyDocument`)을 바꾸는 권한(`iam:UpdateAssumeRolePolicy`)이 **상시도 임시로도 없다**. 임시 권한을 붙이는 절차는 #135(PR-3b)에서 없앴다. 이유는 둘이다.

- 중앙 스택 `alarmops-central`(`central.yaml`)에는 명시적 IAM 역할이 하나도 없다. 신뢰 정책이 바뀔 역할이 없다(SAM 함수 역할은 Lambda 서비스 신뢰로 고정이다). `infra/test/test_trust_anchor_docs_135.py`가 이 전제를 지킨다.
- 고객 계정이 신뢰하는 역할 3개(`AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole`)는 `central-bootstrap.yaml`이 소유하고 `DenyTrustAnchorRoles`(3-2절)가 배포 역할의 변경을 막는다.

**남는 경로(D-57 수용 위험).** 새 역할을 만드는 `CreateRole`로 임의 신뢰를 만드는 경로, 비앵커 역할을 `DeleteRole`로 지우고 다시 만드는 경로는 그대로다. 새 역할의 권한 상한은 권한 경계다. 보완책은 CloudTrail 알림(4-2절)과 plan 승인 전 본문 확인(4-1절)이다.

`deploy-central`의 plan에 신뢰 정책 변경이 보이면 **승인하지 말고 멈춘다.** apply가 `AccessDenied`로 실패하고 롤백될 변경이다. 그 변경이 정말 필요하면 아래 bootstrap 절차로 한다.

### 앵커 역할 3개의 신뢰 정책을 바꿀 때 (사람, bootstrap 스택 갱신)

1. `central-bootstrap.yaml`을 고친 PR을 병합한다. 그 PR에는 `gate:needs-human-step`을 붙인다.
2. 갱신 전에 신뢰 JSON을 저장한다(Git Bash, SSO 세션. 변수에 담는 출력은 `tr -d '\r'`을 거친다).

```bash
P=dev   # 중앙 계정이 따로면 그 계정의 프로필로 바꾼다
D=$(mktemp -d)
for n in AlarmOpsCentral-Engine AlarmOpsCentral-RemediatorCaller AlarmOpsCentral-VercelConsole; do
  aws iam get-role --role-name $n --query Role.AssumeRolePolicyDocument --output json --profile $P > "$D/before-$n.json"
done
ID=$(aws cloudformation detect-stack-drift --stack-name alarmops-central-bootstrap --query StackDriftDetectionId --output text --profile $P | tr -d '\r')
# DetectionStatus가 DETECTION_COMPLETE가 될 때까지 되풀이해서 본다
aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id "$ID" --query DetectionStatus --output text --profile $P | tr -d '\r'
aws cloudformation describe-stack-resource-drifts --stack-name alarmops-central-bootstrap --stack-resource-drift-status-filters MODIFIED DELETED --output json --profile $P
```

3. 갱신은 **GO-LIVE 4-1 10번**의 변경 세트 절차로 한다(`.github/scripts/bootstrap_update_check.py`의 `params`·`changeset`·`drift`·`trust-same`이 파일로 검사한다). 의도한 역할의 `Modify`만 `--expect-change` 목록에 넣고, 그 밖의 줄이 있으면 실행하지 말고 변경 세트를 삭제한다. 앵커 역할 3개의 신뢰·인라인 정책·경계·이름·세션 시간 변경은 PR-2c 범위 밖이다. changeset이 FAIL하면 멈추고, 그 변경 PR이 기대 정책·신뢰 파일 절차를 가져온다. params가 두 스택 값 차이로 FAIL해도 같다. 범위 밖 키: `EngineDbSecretName`·`PermissionsBoundaryName`·`ResourcePrefix`·`VercelProjectName` 값 변경, `SesIdentityArn`·`SesFromAddress` 값 교체와 켜기·끄기, `RemediationExecution` 값 변경.
4. 변경 세트의 `AfterValue`가 H1 저장본(또는 그 PR이 주는 기대 신뢰 파일)과 의미상 같은지를 `changeset`이 본다. `Principal`·`Federated`·외부 계정·`sub`·`aud`가 다르면 FAIL이다. 중단하고 보안 담당과 정한다.
5. 실행 뒤 `UPDATE_COMPLETE`를 확인하고, 10번 12단계(H4)대로 `get-role`을 `after-`로 저장해 H1과 `trust-same`으로 비교한다(키 순서·공백은 무시한다). 드리프트(`drift`)는 `CentralRole`·`VercelConsoleRole`의 비밀 ARN 접미사 각 한 줄만 허용한다. 그 밖의 항목(특히 `AssumeRolePolicyDocument`)이 새로 생기면 FAIL이다.
6. 스택이 `UPDATE_ROLLBACK_FAILED`이면 콘솔에서 스택 → 스택 작업 → **업데이트 롤백 계속**(Continue update rollback)을 한다. 막힌 리소스를 건너뛰는 선택은 원인을 본 뒤에만 한다.
7. **PR-2c에서 맞췄다(#135 12/18 댓글).** `VercelConsole`의 Principal은 Team 공급자(`oidc.vercel.com/<팀>`)이고 bootstrap에 저장된 파라미터는 Global 공급자(`oidc.vercel.com`)였다. PR-2c에서 `VercelOidcProviderArn`·`VercelTeamSlug`를 central 값으로 맞췄다(10번 첫 1회, 기대 변경 `VercelConsoleRole:Modify` 한 건, 신뢰 정책 값은 H1과 같다).

### "Check trust principals" 단계의 역할

`apply`가 끝나면 워크플로(`.github/workflows/deploy-central.yml`의 `apply`)의 **"Check trust principals"** 단계가 위 세 역할의 신뢰 정책을 읽는다(`GetRole`은 허용). Principal이 같은 계정 ARN, `lambda.amazonaws.com`, `VERCEL_OIDC_PROVIDER_ARN`과 정확히 같은 Federated가 아니면 단계가 실패하고 결과 표가 요약에 남는다(`.github/scripts/check_trust_principals.py`). 이 단계는 Condition 키(`aud`·`sub`)가 있는지만 보고 값은 보지 않는다. 값이 바뀐 것은 CloudFormation 드리프트(위 `describe-stack-resource-drifts`)로만 잡힌다. 배포 역할이 이 역할들을 바꿀 수 없게 된 지금 이 단계는 **변경을 막는 장치가 아니라 드리프트 탐지**다. 실패하면 누가 bootstrap 밖에서 신뢰를 바꿨다는 뜻이다. 즉시 보안 담당에게 알리고 bootstrap 사람 갱신으로 템플릿 값으로 되돌린다.

### 계정에 남은 옛 인라인 정책 확인 (사람, 1회)

옛 임시 권한 절차가 정책을 남겼을 수 있다. 지울 대상은 정확한 옛 이름 `AlarmOpsDeployCentral-TrustChange` 하나뿐이다. 그 밖의 이름이 보이면 지우지 말고 보안 담당에게 알린다. 템플릿 테스트(`test_deploy_roles_have_no_inline_policies`)는 템플릿만 보므로 라이브는 사람이 한 번 본다.

```bash
P=dev   # 중앙 계정이 따로면 그 계정의 프로필로 바꾼다
aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P
```

`PolicyNames`가 빈 목록이면 끝이다. `AlarmOpsDeployCentral-TrustChange`가 남아 있으면 지운다.

```bash
aws iam delete-role-policy --role-name AlarmOpsDeployCentral --policy-name AlarmOpsDeployCentral-TrustChange --profile $P
```

## 4-1. plan 승인 전 확인

- [ ] `plan` 요약(IAM changes 표 등)에 아래 중 하나라도 있으면 CloudFormation 콘솔 → 스택 `alarmops-central` → 변경 세트 → 해당 리소스 **세부 정보**를 열어 본문을 읽고 의도한 내용일 때만 승인한다.
  - `AWS::IAM::Role`(및 그 밖의 IAM 변경): `AssumeRolePolicyDocument`의 `Principal`(외부 계정, `Federated`)과 `Condition`을 읽는다.
  - `AWS::SQS::QueuePolicy`: 큐 정책 본문의 `Principal`을 읽는다(외부 계정이 `SendMessage`/`ReceiveMessage`를 받으면 안 된다).
  - `AWS::Lambda::Permission`: `Principal`과 `SourceArn`을 읽는다.
  - `AWS::Events::Rule`: 대상과 이벤트 패턴을 읽는다.
- [ ] 변경이 없으면 "IAM 변경 없음"으로 표시된 줄만 확인한다.

## 4-2. 실고객 연결 전 필수

배포 역할의 IAM·큐·함수 변경을 알리는 **CloudTrail 알림 규칙**을 둔다(us-east-1에 3개, 서울에 3개, 아래 "규칙 3종의 목적"). central-alerts.yaml로 구현(#115)했다(`infra/aws/central-alerts.yaml`). 실고객을 연결하기 전에 끝나야 한다. 규칙 1은 `AlarmOpsDeployCentral` 세션이 부른 호출만, 규칙 2는 `AlarmOpsDeployCentral`과 `AlarmOpsDeployBus` 세션이 부른 호출을 잡는다. 규칙 1·2는 **CloudFormation을 거치지 않은 직접 호출**(`sourceIPAddress`가 `cloudformation.amazonaws.com`이 아닌 것)만 즉시 알린다.

**규칙 1: us-east-1 (IAM은 글로벌 이벤트라 us-east-1로 온다).** 대상 이벤트: `CreateRole`, `UpdateAssumeRolePolicy`, `PutRolePolicy`, `AttachRolePolicy`, `PutRolePermissionsBoundary`, `DeleteRolePermissionsBoundary`, `CreatePolicyVersion`, `SetDefaultPolicyVersion`(마지막 세 개는 배포 역할 정책이 Deny하는 호출이라 거부된 시도가 잡힌다)

```json
{
  "source": [
    "aws.iam"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "CreateRole",
      "UpdateAssumeRolePolicy",
      "PutRolePolicy",
      "AttachRolePolicy",
      "PutRolePermissionsBoundary",
      "DeleteRolePermissionsBoundary",
      "CreatePolicyVersion",
      "SetDefaultPolicyVersion"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral"
          ]
        }
      }
    },
    "sourceIPAddress": [
      {
        "anything-but": "cloudformation.amazonaws.com"
      }
    ]
  }
}
```

**규칙 2: 서울 (`ap-northeast-2`).** 대상 이벤트: SQS `SetQueueAttributes`, Lambda `UpdateFunctionCode*`·`UpdateFunctionConfiguration*`·`AddPermission*`(이름 뒤에 버전 접미사가 붙을 수 있어 prefix 매칭), EventBridge `PutPermission`(버스 허용 목록 역할 `AlarmOpsDeployBus`), Lambda `CreateFunction*`·`CreateEventSourceMapping*`·`UpdateEventSourceMapping*`(CloudTrail 이벤트 이름에 `20150331` 같은 버전 접미사가 붙어 prefix 매칭), EventBridge `PutRule`·`PutTargets`·`RemoveTargets`·`DeleteRule`, Lambda `DeleteFunction*`(버전 접미사 때문에 prefix 매칭), EventBridge `RemovePermission`(버스 허용 목록 회수), API Gateway(`aws.apigateway`) `CreateRoute`·`UpdateRoute`·`DeleteRoute`·`CreateIntegration`·`UpdateIntegration`·`UpdateStage`, Secrets Manager(`aws.secretsmanager`) `CreateSecret`·`DeleteSecret`. 모두 배포 역할 정책(`central-bootstrap.yaml`)이 실제로 허용하는 액션이다. 직접 호출(출처 IP가 CloudFormation이 아님)만 잡으므로 정상 배포 메일은 늘지 않는다.

```json
{
  "source": [
    "aws.sqs",
    "aws.lambda",
    "aws.events",
    "aws.apigateway",
    "aws.secretsmanager"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "SetQueueAttributes",
      {
        "prefix": "UpdateFunctionCode"
      },
      {
        "prefix": "UpdateFunctionConfiguration"
      },
      {
        "prefix": "AddPermission"
      },
      "PutPermission",
      {
        "prefix": "CreateFunction"
      },
      {
        "prefix": "CreateEventSourceMapping"
      },
      {
        "prefix": "UpdateEventSourceMapping"
      },
      "PutRule",
      "PutTargets",
      "RemoveTargets",
      "DeleteRule",
      {
        "prefix": "DeleteFunction"
      },
      "RemovePermission",
      "CreateRoute",
      "UpdateRoute",
      "DeleteRoute",
      "CreateIntegration",
      "UpdateIntegration",
      "UpdateStage",
      "CreateSecret",
      "DeleteSecret"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral",
            "AlarmOpsDeployBus"
          ]
        }
      }
    },
    "sourceIPAddress": [
      {
        "anything-but": "cloudformation.amazonaws.com"
      }
    ]
  }
}
```

**규칙 3종의 목적과 운영법 (소음 줄이기).** 정상 자동 배포 한 번에 개별 리소스 이벤트가 메일 약 11통이 되어 읽히지 않았다. 탐지력은 유지하고 소음만 줄이도록 목적별로 나눴다. CloudFormation 경유 개별 변경은 배포 메일 1통으로 대체하고, 직접 호출과 거부는 즉시 알린다.

| 종류 | 규칙 이름 | 리전 | 잡는 것 | 긴급도 |
|---|---|---|---|---|
| 직접 호출 | `AlarmOpsGuard-iam-change`(규칙 1), `AlarmOpsGuard-service-change`(규칙 2) | us-east-1, 서울 | 위 이벤트 중 `sourceIPAddress`가 `cloudformation.amazonaws.com`이 아닌 호출. 사람이 콘솔·CLI로 부른 것이거나 탈취된 세션 | 즉시 확인 |
| 거부된 시도 | `AlarmOpsGuard-iam-denied`, `AlarmOpsGuard-service-denied` | us-east-1, 서울 | 같은 이벤트와 CloudFormation `ExecuteChangeSet`·`CreateStack`·`UpdateStack`·`DeleteStack`(source `aws.cloudformation` 추가) 중 `errorCode`가 있는 호출. 출처 IP 조건이 없어 CloudFormation 경유 거부도 잡는다. 메일 첫 줄이 `"severity": "URGENT - denied call by the deploy role"` | 긴급 |
| 신뢰 정책 | `AlarmOpsGuard-iam-trust` | us-east-1 | `CreateRole`·`UpdateAssumeRolePolicy`(배포 역할 세션). 출처 IP 조건 없음, CloudFormation 경유 성공도 알린다 | 즉시 확인 |
| 배포 1회 | `AlarmOpsGuard-deploy` | 서울만 | CloudFormation `ExecuteChangeSet`·`CreateStack`·`UpdateStack`·`DeleteStack`(배포 역할 세션). 메일 1통에 stackName·changeSetName·eventTime·sourceIPAddress·eventID | 대조 |

- **배포 메일 대조 절차:** 배포 메일을 받으면 같은 시각의 GitHub Actions `deploy-central`/`bus-allowlist` 실행과 대조한다. 대응 실행이 없거나 changeSetName이 `samcli-deploy*`·우리 워크플로가 만드는 이름 규칙과 다르면 침해로 보고 배포 역할을 즉시 비활성화한다(예: `aws iam put-role-policy --role-name AlarmOpsDeployCentral --policy-name EmergencyDenyAll --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Deny","Action":"*","Resource":"*"}]}'`, 버스 역할도 같게). 남은 한계: 공격자가 GitHub `central` 환경을 통해 정상 경로로 배포하면 메일로 구별할 수 없다. 이는 main 보호·CODEOWNERS가 통제한다.
- **운영법:** 배포 메일(`AlarmOpsGuard-deploy`)이 오면 GitHub Actions 실행과 대조한다. 실행 시각·스택 이름이 맞으면 그 배포의 개별 리소스 변경 메일은 오지 않는 것이 정상이다. 배포 메일이 왔는데 대응하는 Actions 실행이 없으면 즉시 조사한다. 직접 호출 메일과 거부 메일은 정상 운영에서 오지 않으므로 오면 곧바로 조사한다.
- **탐지력이 유지되는 근거:** 배포 역할이 CloudFormation으로 하는 모든 변경은 `ExecuteChangeSet`(또는 `CreateStack`·`UpdateStack`) 이벤트로 드러나고, 변경 내용은 `plan` 승인 때 본 change set과 대조한다. CloudFormation을 거치지 않고 부른 것은 직접 호출 규칙이, 거부된 것은 출처와 관계없이 거부 규칙이 잡는다.
- **알려진 한계:** `sourceIPAddress`는 호출자가 CloudFormation 서비스일 때 `cloudformation.amazonaws.com`이다. 배포 역할의 변경이 CloudFormation 경유로 일어나는 한 개별 리소스 메일은 오지 않는다.
- 이 서울 배포 규칙은 us-east-1에 두지 않는다(`IsNotUsEast1`). CloudFormation 이벤트는 스택이 있는 리전에서 온다.

**규칙 3: 거부된 시도 (리전별, 규칙 1·2와 같은 `eventName`·`userName`).** 위 `eventName` 목록과 같고 `errorCode`가 있는 이벤트를 출처 IP와 관계없이 잡는다.

us-east-1 (`AlarmOpsGuard-iam-denied`):

```json
{
  "source": [
    "aws.iam",
    "aws.cloudformation"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "CreateRole",
      "UpdateAssumeRolePolicy",
      "PutRolePolicy",
      "AttachRolePolicy",
      "PutRolePermissionsBoundary",
      "DeleteRolePermissionsBoundary",
      "CreatePolicyVersion",
      "SetDefaultPolicyVersion",
      "ExecuteChangeSet",
      "CreateStack",
      "UpdateStack",
      "DeleteStack"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral"
          ]
        }
      }
    },
    "errorCode": [
      {
        "exists": true
      }
    ]
  }
}
```

서울 (`AlarmOpsGuard-service-denied`):

```json
{
  "source": [
    "aws.sqs",
    "aws.lambda",
    "aws.events",
    "aws.apigateway",
    "aws.secretsmanager",
    "aws.cloudformation"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "SetQueueAttributes",
      {
        "prefix": "UpdateFunctionCode"
      },
      {
        "prefix": "UpdateFunctionConfiguration"
      },
      {
        "prefix": "AddPermission"
      },
      "PutPermission",
      {
        "prefix": "CreateFunction"
      },
      {
        "prefix": "CreateEventSourceMapping"
      },
      {
        "prefix": "UpdateEventSourceMapping"
      },
      "PutRule",
      "PutTargets",
      "RemoveTargets",
      "DeleteRule",
      {
        "prefix": "DeleteFunction"
      },
      "RemovePermission",
      "CreateRoute",
      "UpdateRoute",
      "DeleteRoute",
      "CreateIntegration",
      "UpdateIntegration",
      "UpdateStage",
      "CreateSecret",
      "DeleteSecret",
      "ExecuteChangeSet",
      "CreateStack",
      "UpdateStack",
      "DeleteStack"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral",
            "AlarmOpsDeployBus"
          ]
        }
      }
    },
    "errorCode": [
      {
        "exists": true
      }
    ]
  }
}
```

**배포 1회 규칙 (서울, `AlarmOpsGuard-deploy`).**

```json
{
  "source": [
    "aws.cloudformation"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "ExecuteChangeSet",
      "CreateStack",
      "UpdateStack",
      "DeleteStack"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral",
            "AlarmOpsDeployBus"
          ]
        }
      }
    }
  }
}
```

**IAM 신뢰 규칙 (us-east-1, `AlarmOpsGuard-iam-trust`).** `CreateRole`·`UpdateAssumeRolePolicy`를 `AlarmOpsDeployCentral` 세션이 부르면 **출처 IP 조건 없이**(CloudFormation 경유 성공도) 알린다. 외부 신뢰 역할이 CloudFormation으로 만들어지는 경로를 잡기 위함이다. 정상 배포에서는 역할 정의를 바꿀 때만 온다. 메일에 roleName, eventTime, sourceIPAddress, eventID가 들어간다.

```json
{
  "source": [
    "aws.iam"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "CreateRole",
      "UpdateAssumeRolePolicy"
    ],
    "userIdentity": {
      "sessionContext": {
        "sessionIssuer": {
          "userName": [
            "AlarmOpsDeployCentral"
          ]
        }
      }
    }
  }
}
```

**버스 정책 규칙 (서울, `AlarmOpsGuard-bus-policy`, 블록 6).** 버스 허용 목록 문장 `acct-<12자리>`는 전용 함수가 `PutPermission`·`RemovePermission`으로 쓴다(D-68). 부르는 주체 조건을 두지 않아 누가 어떤 경로로 바꿔도 메일 1통이 온다. 정상 연결·해지마다 1통이 오므로 콘솔의 연결 이력과 대조하고, 대응하는 연결이 없으면 곧바로 조사한다. 수동 `bus-allowlist` 워크플로 실행 1회는 `service-change`(배포 역할의 직접 호출)와 `bus-policy` 메일 2통이다.

```json
{
  "source": [
    "aws.events"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      "PutPermission",
      "RemovePermission"
    ]
  }
}
```

**버스 함수 규칙 (서울, `AlarmOpsGuard-bus-function`, 블록 7).** 함수 `<ResourcePrefix>-bus-allowlist`의 코드·설정·권한·동시성 변경을 누가 어떤 경로로 해도 알린다. 함수 이름은 `requestParameters.functionName`의 접미사(`-bus-allowlist`)로 고른다(요청이 ARN 형태로 올 수도 있다). 부트스트랩 스택을 사람이 갱신하면(H2, `MIGRATE-CENTRAL.md` 7절) `CreateFunction`·`UpdateFunctionCode` 메일이 온다. 함수 호출(`Invoke`)은 데이터 이벤트라 이 규칙으로는 알 수 없다. 호출은 함수 로그의 키 `bus.allow_added`·`bus.allow_removed`·`bus.allow_refused`로 본다.

```json
{
  "source": [
    "aws.lambda"
  ],
  "detail-type": [
    "AWS API Call via CloudTrail"
  ],
  "detail": {
    "eventName": [
      {
        "prefix": "UpdateFunctionCode"
      },
      {
        "prefix": "UpdateFunctionConfiguration"
      },
      {
        "prefix": "DeleteFunction"
      },
      {
        "prefix": "CreateFunction"
      },
      {
        "prefix": "AddPermission"
      },
      {
        "prefix": "RemovePermission"
      },
      {
        "prefix": "PutFunctionConcurrency"
      },
      {
        "prefix": "DeleteFunctionConcurrency"
      }
    ],
    "requestParameters": {
      "functionName": [
        {
          "suffix": "-bus-allowlist"
        }
      ]
    }
  }
}
```

- **넣지 않은 이벤트:** `DeleteRolePolicy`, `DetachRolePolicy`는 규칙 1에 넣지 않았다. 권한을 줄이는 쪽이고 정상 스택 업데이트마다 나와 소음이다.
- Lambda `DeleteEventSourceMapping*`는 넣지 않았다. 권한 확대가 아니라 서비스 중단(가용성 영향)이고 이 규칙의 목적 밖이다. `DeleteFunction*`는 직접 호출만 잡으므로 소음이 없어 보안 검토 권고(#115)로 넣었다.
- `CreateFunction` prefix는 `CreateFunctionUrlConfig`도 잡는다. 함수 URL 생성도 보고 싶은 변경이라 그대로 둔다.
- 메일 본문은 InputTransformer로 요약한다: 규칙 이름, eventName, errorCode(비어 있으면 성공), 실행 역할, 대상(roleName·policyArn·functionName·name·rule·queueUrl·eventSourceMappingUuid 중 있는 것. `UpdateEventSourceMapping`의 식별자 경로 `requestParameters.uUID`는 CloudTrail 실제 이벤트로 확인 필요), eventTime, sourceIPAddress, userAgent, awsRegion, eventID. 원시 이벤트 전체는 넣지 않는다. 자세한 내용은 eventID로 CloudTrail에서 찾는다.
- **추적 전제:** `AWS API Call via CloudTrail` 이벤트를 받으려면 그 리전에 관리 이벤트를 기록하는 추적이 필요하다(CT 조직 추적으로 충분한지는 계정마다 다를 수 있음).
- **완료 조건:** 배포 후 각 리전에서 시험 호출로 메일 수신을 확인한다. 거부되는 호출은 배포 역할이 아닌 주체로 부르면 규칙에 안 잡히므로 시험 호출로 쓸 수 없다. 절차는 SNS 토픽 publish 시험 + 실제 배포 1회 후 메일 수신 확인이다. 거부 경로 실측은 운영 중 불가하다(배포 역할로 일부러 거부 호출을 만들지 않는다). 허용 이벤트 1건(정상 배포) 수신으로 경로를 확인한다.
- 대상: SNS 토픽(구독은 보안 담당 이메일). 이메일 직접 대상은 EventBridge가 지원하지 않으므로 SNS를 거친다.
- **SNS 토픽은 규칙과 같은 리전에 둔다.** 리전마다 토픽을 하나씩 둔다(us-east-1에도 토픽을 둔다). 다른 리전의 버스나 토픽으로 넘기지 않는다. 토픽 정책에서 `events.amazonaws.com`의 `sns:Publish`를 허용한다.
- 정상 배포(CloudFormation 경유)에는 `AlarmOpsGuard-deploy` 메일 1통만 온다(역할 정의를 바꾸는 배포에서만 `AlarmOpsGuard-iam-trust` 메일이 더 온다). 그 메일을 `plan` 승인 때 읽은 변경·Actions 실행과 대조하고, 맞지 않으면 신뢰 정책을 확인한다.
- 알림 규칙과 SNS는 배포 역할이 만들지 않는다. 사람이 만든다(배포 역할이 자기 알림을 끌 수 없게).

**배포 절차 (사람, 리전마다 한 번씩).** 같은 템플릿 `infra/aws/central-alerts.yaml`을 두 리전에 같은 스택 이름 `alarmops-central-alerts`로 올린다. 이 스택은 GitHub Actions가 배포하지 않는다.

1. 대상 리전은 `us-east-1`(IAM 규칙 `AlarmOpsGuard-iam-change`·`AlarmOpsGuard-iam-denied`·`AlarmOpsGuard-iam-trust`)과 `ap-northeast-2`(서비스 규칙 `AlarmOpsGuard-service-change`·`AlarmOpsGuard-service-denied`, 배포 규칙 `AlarmOpsGuard-deploy`)다. 리전에 따라 템플릿이 규칙을 고른다.
2. 스택 이름은 정확히 `alarmops-central-alerts`로 한다. 부트스트랩의 `CentralStackName`·`BusStackName` 값과 달라야 한다. 같으면 배포 역할이 이 스택을 바꾸거나 지울 수 있다. 두 파라미터가 이 이름이면 bootstrap Rules `StackNamesAreDifferent`가 스택 생성·갱신을 막는다(#115). bootstrap 스택을 갱신해야 반영된다.
3. 파라미터 `AlertEmail`에 보안 담당 이메일을 넣는다. `ResourcePrefix`는 `AlarmOpsGuard`로 고정이다.
4. 스택이 `CREATE_COMPLETE`가 되면 두 리전 모두에서 구독 확인 메일의 링크를 눌러 구독을 `Confirmed`로 만든다(`aws sns list-subscriptions-by-topic`으로 확인).
5. 시험 알림을 보낸다. SNS 토픽에서 시험 메시지를 발행해 메일이 오는지 보고, 관리 이벤트를 기록하는 추적이 그 리전에 있는지 확인한다(위 추적 전제). 추적이 없으면 이벤트가 오지 않는다. 이어서 실제 배포 1회 후 규칙 메일이 오는지 확인한다(완료 조건).
6. 배포 역할은 이 스택의 규칙·토픽·스택을 바꿀 권한이 없어야 한다. `python -m unittest discover -s infra/test`의 격리 검사가 부트스트랩 정책 전체를 검사한다.

**되돌리기.** 스택을 삭제하면 규칙·토픽·구독이 함께 지워진다(남는 리소스 없음, Retain 없음): `aws cloudformation delete-stack --stack-name alarmops-central-alerts --region <리전>`. 삭제하면 알림이 사라지므로 실고객 연결 중 삭제 금지.

- 후속 아이디어: `AlarmOpsCentral-*` 역할에 대한 `AssumeRole`·`AssumeRoleWithWebIdentity`를 평소와 다른 주체가 부르면 알리는 규칙.

## 5. 부트스트랩 스택 올리기 (사람, 중앙 계정, 서울)

손으로 만드는 것은 없다. **스택 하나와 스크립트 하나**로 끝난다.

| 무엇 | 어디서 | 만드는 것 |
|---|---|---|
| 스택 `alarmops-central-bootstrap` (`infra/aws/central-bootstrap.yaml`) | CloudFormation 콘솔 | GitHub OIDC 공급자, Vercel OIDC 공급자, SAM 아티팩트 버킷, 경계 정책 `AlarmOpsCentral-RoleBoundary`, 역할 `AlarmOpsDeployCentral`, `AlarmOpsDeployBus`, 버스 허용 목록 함수 `alarmops-bus-allowlist`와 그 역할 `AlarmOpsBusAllowlist`·관리형 정책·로그 그룹(3-3) |
| 스크립트 `infra/scripts/setup-github-environments.sh` | 본인 터미널 | GitHub 환경 `central`·`central-bus`·`production`과 변수 |

배포 역할이 자기 자신을 만들 수 없다(닭과 달걀). 그래서 파이프라인이 아니라 사람이 이 템플릿을 한 번 올린다. 중앙 계정을 옮길 때도 새 계정에서 이 스택 하나와 스크립트 하나면 된다(D-58).

문서 1·2·3a~3c·3-1·3-3절의 JSON과 템플릿의 정책은 같아야 한다. `infra/test/test_central_bootstrap.py`가 문서의 json 블록을 파싱해 자리표시자를 바꾼 뒤 템플릿과 비교한다. 문서나 템플릿 한쪽만 고치면 테스트가 실패한다.

**기존 스택 업데이트 안내.** 인라인 정책 `AlarmOpsDeployCentral-Policy`·`AlarmOpsDeployBus-Policy`를 쓰던 스택을 업데이트하면 인라인 정책은 삭제되고 관리형 정책 4개가 새로 붙는다. CloudFormation이 같은 업데이트 안에서 처리하므로(정책 생성, 역할에 붙이기, 인라인 정책 삭제 순) 권한 공백은 잠깐이다. 업데이트가 끝날 때까지 `deploy-central`·`bus-allowlist`를 돌리지 않는다. 이 업데이트에는 `apigateway:TagResource`·`UntagResource`(#104)도 함께 반영된다.

### 5-1. 올리는 사람에게 필요한 것과 순서

- 중앙 계정 관리자 세션(SSO·MFA). 에이전트가 아니라 사람이 한다.
- 필요한 권한(관리자 권한이면 충분하다): `cloudformation:CreateStack`, 템플릿 업로드, IAM의 `CreateRole`·`PutRolePolicy`·`CreatePolicy`·`CreateOpenIDConnectProvider`(공급자를 새로 만들 때), S3의 `CreateBucket`·`PutBucketVersioning`·`PutEncryptionConfiguration`·`PutBucketPublicAccessBlock`(버킷을 새로 만들 때).
- **IAM 승인: `CAPABILITY_NAMED_IAM`이 필요하다.** 역할과 정책에 이름(`AlarmOpsDeployCentral` 등)을 고정했기 때문에 `CAPABILITY_IAM`으로는 안 된다. 콘솔에서는 마지막 화면의 체크 상자("AWS CloudFormation이 사용자 지정 이름으로 IAM 리소스를 생성할 수 있음을 승인합니다")다.
- 순서:
  1. 0절 체크리스트를 끝낸다.
  2. 이 스택을 올린다(5-2). **다른 스택보다 먼저다.** 배포 역할이 이 스택에 있다.
  3. 버스 스택 `alarmops-central-bus`(`central-bus.yaml`)를 올린다(GO-LIVE 4-1의 1~2번). 이 스택과 서로 의존하지 않는다(역할 정책은 이름 문자열만 쓴다).
  4. 스크립트를 돌린다(5-4).
  5. `deploy-central`의 `plan`을 돌린다(GO-LIVE 4-3).

### 5-2. 콘솔 클릭 순서

1. CloudFormation → 스택 → **스택 생성** → 새 리소스 사용(표준).
2. 템플릿 지정: **템플릿 파일 업로드** → 저장소의 `infra/aws/central-bootstrap.yaml`(약 54KB). **#135 PR-2b 병합 뒤**: 이 템플릿은 중앙 역할 3개를 import용으로 갖고 있어, `alarmops-central`이 이미 만든 계정에서는 생성·일반 업데이트가 `AlreadyExists`로 실패한다. 이미 운영 중인 계정은 IMPORT H2(`docs/GO-LIVE.md` 4-1 H0 9번)를 먼저 하고, 그 뒤 bootstrap 갱신은 GO-LIVE 4-1 10번의 변경 세트 절차로 한다.
3. 스택 이름: 정확히 `alarmops-central-bootstrap`.
4. 파라미터. 대부분 기본값 그대로 둔다.
   - `GitHubOidcProviderArn`: 이 계정에 `token.actions.githubusercontent.com` 공급자가 **이미 있으면** IAM → 자격 증명 공급자에서 ARN을 복사해 붙인다. 없으면 비워 둔다(스택이 만든다). 공급자는 계정에 하나뿐이라 있는데 비워 두면 생성이 실패하고 스택이 롤백된다(피해는 없다).
   - `VercelOidcProviderArn`: `oidc.vercel.com` 공급자가 이미 있으면 ARN을, 없으면 비운다.
   - `VercelTeamSlug`: **항상 필수**(Rules가 막는다). Vercel 팀 슬러그(소문자·숫자·하이픈, 1~63자). 공급자의 대상(aud)과 Vercel 역할 신뢰의 `aud`가 `https://vercel.com/<슬러그>`가 된다.
   - `VercelProjectName`: **필수, 기본값 없음**(#135 PR-2b). Vercel 프로젝트 이름. Vercel 역할 신뢰의 `sub`에 들어가며 `alarmops-central`의 같은 파라미터와 같은 값이다.
   - `SesIdentityArn`·`SesFromAddress`: 함께 넣거나 함께 비운다(Rules). `EngineDbSecretName`·`RemediationExecution`: 기본값, `alarmops-central`과 같은 값이어야 한다.
   - `SamArtifactBucketName`: 버킷이 이미 있으면 그 이름을, 없으면 비운다(스택이 `alarmops-central-artifacts-<계정 ID>`를 만든다).
   - `GitHubRepo`: 기본 `hkjs96@75015048/alarmops@1451138684`(GitHub가 보내는 sub 형식 그대로, 불변 ID 포함).
   - `BusAllowlistDenyAccountIds`(D-68): 비워 둔다. 중앙 계정은 항상 버스 허용 목록 추가·제거가 거부되고(`DENIED_ACCOUNT`), 이 값은 추가로 거부할 계정(12자리, 쉼표 구분)이다. 거부 목록 계정을 빼려면 수동 `bus-allowlist` `action=remove`를 쓴다.
   - `CentralStackName`·`BusStackName`·`BusName`·`ResourcePrefix`·`PermissionsBoundaryName`: 기본값(`ResourcePrefix`·`PermissionsBoundaryName`은 `alarmops-central`과 같아야 한다). `central.yaml`·`central-bus.yaml`에서 이름을 바꾼 경우에만 같이 바꾼다.
5. 스택 옵션: **종료 방지(Termination protection)를 켠다.** 실수로 지우는 것을 막는다.
6. 검토 화면 맨 아래 **IAM 승인 체크**(위 `CAPABILITY_NAMED_IAM`)를 켜고 **스택 생성**.
7. 상태가 `CREATE_COMPLETE`가 되면 **출력** 탭을 연다.
   - `DeployCentralRoleArn` → GitHub `central` 변수 `CENTRAL_DEPLOY_ROLE_ARN`
   - `DeployBusRoleArn` → GitHub `central-bus` 변수 `CENTRAL_BUS_DEPLOY_ROLE_ARN`
   - VercelOidcProviderArn → `central` 환경 비밀 `VERCEL_OIDC_PROVIDER_ARN`(`gh secret set VERCEL_OIDC_PROVIDER_ARN --repo hkjs96/alarmops --env central`, 스크립트는 넣지 않는다)
   - `SamArtifactBucketName` → `central` 변수 `SAM_ARTIFACT_BUCKET`
   - `PermissionsBoundaryArn`, `GitHubOidcProviderArn`: 확인용
   - `BusAllowlistFunctionName`, `BusAllowlistRoleArn`(D-68): 확인용. 전용 역할의 신뢰 정책은 이 스택(사람 SSO)이 만들고 배포 역할은 바꾸지 못한다(`DenyBusAllowlistAnchor`). 배포 역할은 이 역할의 신뢰를 바꾸지 못하고, 바꿀 때는 bootstrap 갱신만 쓴다(4장)
8. Vercel 대시보드에서 OIDC 발급자 모드가 **Global**인지 본다(GO-LIVE 4-1의 5번). 이것만은 AWS 밖이라 손으로 한다.
9. 변수는 복사하지 않고 5-4의 스크립트가 출력에서 읽어 넣게 해도 된다.

### 5-3. 이미 손으로 일부를 만든 경우

이 스택은 **이름이 겹치면 생성이 실패한다**(롤백되고 아무것도 남지 않는다). 아래처럼 정리한 뒤 올린다.

| 이미 만든 것 | 할 일 |
|---|---|
| 역할 `AlarmOpsDeployCentral`, `AlarmOpsDeployBus`, 관리형 정책 `AlarmOpsDeployCentral-Cfn`·`-Iam`·`-Services`, `AlarmOpsDeployBus` | 지운다(관리형 정책은 역할에서 뗀 뒤 지운다. 옛 인라인 정책 `AlarmOpsDeployCentral-Policy`, `AlarmOpsDeployBus-Policy`는 역할과 함께 사라진다). 지우기 전에 GitHub 변수의 ARN이 바뀌지 않는지 본다. 이름이 같아 ARN은 같다. 단 **삭제와 생성 사이에는 배포가 돌지 않게** 한다 |
| 경계 정책 `AlarmOpsCentral-RoleBoundary` | 지운다. **단 스택 `alarmops-central`이 이미 있으면 그 역할들이 이 정책을 경계로 쓰고 있어 지울 수 없다(`DeleteConflict`).** 그때는 사람이 보안 담당과 정한다(예: 중앙 스택을 먼저 지우고 다시 올리기). CloudFormation 리소스 가져오기(import)는 역할·정책에 `DeletionPolicy`가 없어 이 템플릿 그대로는 쓸 수 없다 |
| GitHub OIDC 공급자 | 지우지 않는다. 파라미터 `GitHubOidcProviderArn`에 ARN을 넘긴다 |
| Vercel OIDC 공급자 | 지우지 않는다. `VercelOidcProviderArn`에 ARN을 넘긴다 |
| SAM 아티팩트 버킷 | 지우지 않는다. `SamArtifactBucketName`에 이름을 넘긴다. 아래 체크리스트를 먼저 확인한다(이 스택은 기존 버킷을 고치지 않는다). 기본은 스택이 새로 만드는 쪽이다 |
| GitHub 환경·변수 | 그대로 둔다. 스크립트는 이미 있는 것을 덮어쓴다 |

기존 버킷을 넘기기 전 체크리스트(하나라도 아니면 넘기지 않고 비워 둔다):

- [ ] 버킷 소유 계정이 이 중앙 계정이다(다른 계정 버킷이면 배포 역할 정책이 닿지 않거나 남의 버킷에 코드를 올리게 된다).
- [ ] 이 용도 전용이다(다른 데이터·다른 시스템의 쓰기 권한이 없다).
- [ ] 서울 리전이다.
- [ ] 퍼블릭 액세스 차단 4개가 모두 켜져 있다.
- [ ] 버전 관리가 켜져 있다.
- [ ] 기본 암호화(SSE-S3 이상)가 켜져 있다.
- [ ] (권장) 새 버킷에는 스택이 `BucketOwnerEnforced`와 HTTPS 외 접근 거부 정책도 둔다. 기존 버킷에도 같은 설정이 있는지 본다.

### 5-4. GitHub 환경과 변수 (스크립트, 사람이 실행)

CloudFormation은 GitHub 환경을 만들 수 없다. `infra/scripts/setup-github-environments.sh`가 `gh api`로 한다. `gh`는 저장소 관리자 권한으로 로그인해 있어야 한다.

```bash
# 먼저 --dry-run으로 무엇을 부를지만 본다(아무것도 호출하지 않는다).
infra/scripts/setup-github-environments.sh --repo hkjs96/alarmops --reviewer <본인 GitHub ID> --from-stack --dry-run
# 본인이 연 SSO 세션에서 실행. --from-stack은 describe-stacks --query로 스택 출력을 읽는다.
infra/scripts/setup-github-environments.sh --repo hkjs96/alarmops --reviewer <본인 GitHub ID> --from-stack \
  --var central:VERCEL_PROJECT_NAME=<프로젝트 이름>
```

- 환경 `central`, `central-bus`, `production`(`--envs`로 바꿈)을 만들고, 필수 승인자 한 명, `prevent_self_review=false`, `can_admins_bypass=false`, 배포 브랜치는 사용자 지정 정책으로 `main`만 둔다. 이미 있으면 설정을 덮어쓰고 type이 branch이고 name이 `main`인 것 외 정책은 지운다(목록을 읽지 못하면 중단한다).
- `--from-stack`이 넣는 변수: `central`의 `CENTRAL_DEPLOY_ROLE_ARN`, `SAM_ARTIFACT_BUCKET`과 `central-bus`의 `CENTRAL_BUS_DEPLOY_ROLE_ARN`. 그 밖의 변수(`VERCEL_PROJECT_NAME` 등 GO-LIVE 4-2 표)는 `--var 환경:이름=값`으로 준다. 같은 이름이면 `--var`가 이긴다. 식별 값 다섯 개는 비밀이라 `--var`를 거부하고 `gh secret set … --env central`로 넣는다(GO-LIVE 4-2).
- 여러 번 실행해도 같은 결과다(변수는 있으면 갱신, 없으면 생성).
- **비밀 값은 스크립트에 넣지 않는다.** 이름에 `TOKEN`·`SECRET`·`PASSWORD`·`PASS`·`PRIVATE`·`KEY`·`CREDENTIAL`·`AUTH`·`CERT`·`APIKEY`가 있는 `--var`는 대소문자와 상관없이 거부하고, 값이 `AKIA`·`ghp_`·`github_pat_`·`-----BEGIN`으로 시작해도 거부한다. `VERCEL_TOKEN` 등은 `gh secret set`을 사람이 직접 실행한다(스크립트가 끝에 명령을 안내한다).
- 두 환경의 ARN은 서로 다르다. `central` 환경에는 `CENTRAL_BUS_DEPLOY_ROLE_ARN`을 두지 않는다.

### 5-5. 이 스택은 배포 역할이 고칠 수 없다

- 배포 역할 정책 어디에도 이 스택(`stack/alarmops-central-bootstrap/*`), 이 스택이 만든 역할 `AlarmOpsDeployCentral`·`AlarmOpsDeployBus`, 경계 정책에 쓰기를 허용하는 문장이 없다. 허용 문장의 리소스 패턴은 `stack/<중앙 스택 이름>/*`, `stack/<버스 스택 이름>/*`, `role/AlarmOpsCentral-*`, `role/<중앙 스택 이름>-*`뿐이고 `AlarmOpsDeploy…`는 어디에도 걸리지 않는다. 경계 정책과 배포 관리형 정책의 수정은 `DenyBoundaryPolicyChange`(새 버전·기본 버전·삭제)와 `DenyDeployPolicyAttachment`(붙이기·떼기)가 막는다.
- OIDC 공급자·버킷의 정책을 바꾸는 IAM·S3 권한(`iam:*OpenIDConnectProvider*`, `s3:PutBucketPolicy` 등)도 허용하지 않는다. 버킷에는 객체 쓰기·읽기와 목록만 준다.
- 이 사실은 `test_central_bootstrap.py`의 `DeployRolesCannotTouchThisStack`가 확인한다(허용 문장의 리소스 패턴이 스택·두 역할·경계·두 공급자 ARN과 맞지 않는지).
- 이 스택 자체에는 Deny를 더하지 않았다. 이미 허용이 없는 것에 Deny를 더하면 문서 JSON과 템플릿이 따로 노는 지점이 하나 늘 뿐이다. 예외는 이 스택이 만드는 버스 허용 목록 함수 묶음(역할 `AlarmOpsBusAllowlist`, 관리형 정책, 함수, 로그 그룹)이다. 함수 이름과 로그 그룹은 `LambdaFunctions`·`LogGroups`의 `alarmops-*` 허용에 걸리므로 `DenyBusAllowlistAnchor`가 정확한 ARN 6개를 조건 없이 거부한다(3-2, 3-3). 고객이 신뢰하는 중앙 역할 3개도 `DenyTrustAnchorRoles`가 정확한 ARN 3개를 거부한다(3-2, #135). 다만 `CentralStackName`·`BusStackName`이 서로 같거나 이 스택 이름(`alarmops-central-bootstrap`)이면 허용이 걸리므로 템플릿 Rules가 생성을 막는다.
- 이 스택의 변경 세트 이름은 `samcli-deploy`로 시작하지 않게 한다(콘솔이 붙이는 기본 이름을 쓰면 된다). 배포 역할의 변경 세트 권한(`changeSet/samcli-deploy*/*`)에 걸리지 않게 하려는 것이다.
- 스택을 올린 뒤(갱신 뒤에도) 두 역할의 신뢰 정책에서 `sub`가 `repo:<소유자>/<저장소>:environment:central`과 `…:central-bus` 정확히 하나씩이고 `*`가 없는지 IAM 콘솔에서 확인한다.
- 이 스택은 사람이 같은 콘솔 절차로 갱신한다(변경 세트를 읽고 실행). 정책을 바꾸면 문서 JSON도 같이 고친다. **IMPORT H2(GO-LIVE 4-1 H0 9번) 전 계정은 9번을 먼저 하고, 그 뒤 bootstrap 갱신은 GO-LIVE 4-1 10번의 변경 세트 절차로 한다.**
- **H0: `DenyTrustAnchorRoles` 반영 갱신(이미 올린 스택, 1회).** 이 Deny는 템플릿에 들어간 것만으로는 계정에 없다. 사람이 갱신해야 적용된다.
  1. 어디서: 중앙 계정, CloudFormation 콘솔, 서울, SSO. 에이전트는 하지 않는다.
  2. 스택 `alarmops-central-bootstrap` → 업데이트 → Replace existing template → `infra/aws/central-bootstrap.yaml`. 파라미터는 전부 이전 값. 이 H0는 PR-2b(#414) 병합 전에만 성립한다(병합 뒤에는 필수 파라미터 `VercelProjectName`이 생겨 "전부 이전 값"이 불가능하고 일반 업데이트가 실패한다).
  3. 변경 세트에 `AlarmOpsDeployCentral-Iam` 관리형 정책의 `Modify` 한 건만 있고 `Replacement`가 `False`인지 읽는다. 다른 줄이 있거나 `Replacement`가 `True`이면 실행하지 말고 변경 세트를 삭제한다.
  4. 실행 뒤 증거(조회만, 사람이 SSO 세션에서):
     ```bash
     # P는 중앙 계정 프로필 이름이다(PoC는 dev). 꺾쇠 자리표시자는 Git Bash가 리다이렉션으로 읽으니 쓰지 않는다.
     P=dev
     A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
     ROLE=arn:aws:iam::$A:role/AlarmOpsDeployCentral
     # (a) 인라인 정책이 남아 있지 않다(옛 임시 권한 절차의 잔재 확인): PolicyNames가 빈 목록
     aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P
     # (b) 붙은 관리형 정책이 -Cfn·-Iam·-Services인지 본다
     aws iam list-attached-role-policies --role-name AlarmOpsDeployCentral --profile $P
     # (c) 15줄(5동작 x 3역할) 모두 explicitDeny. 리소스별 결과는 ResourceSpecificResults에 나온다
     aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
       --action-names iam:UpdateAssumeRolePolicy iam:PutRolePolicy iam:DeleteRole iam:UpdateRole iam:AttachRolePolicy \
       --resource-arns arn:aws:iam::$A:role/AlarmOpsCentral-Engine arn:aws:iam::$A:role/AlarmOpsCentral-RemediatorCaller arn:aws:iam::$A:role/AlarmOpsCentral-VercelConsole \
       --query 'EvaluationResults[].ResourceSpecificResults[].[EvalResourceName,EvalResourceDecision]' --output table --profile $P
     ```
  5. H0 뒤 deploy-central은 세 역할을 바꿀 수 없다(`AccessDenied`, `UPDATE_ROLLBACK_FAILED`가 될 수 있다). #135 PR-3 병합 뒤에는 `central.yaml`에 이 세 역할이 없고, 역할은 IMPORT H2(`docs/GO-LIVE.md` 4-1 H0 9번) 전까지 어느 스택에도 없다. 역할 변경은 `central-bootstrap.yaml` 갱신(사람)으로만 한다. 알아보는 법과 복구는 `docs/GO-LIVE.md` "막혔을 때" 표.

### 5-6. 버스 스택을 이 스택에 합치지 않는 이유

합치지 않는다. 버스 스택은 이벤트 버스 하나이고 `AlarmOpsDeployBus`가 아직 그 스택의 `UpdateStack` 권한을 갖는다(후속 정리). 합치면 그 역할이 이 스택(역할·경계 정책 포함)을 고칠 수 있어야 해서 5-5가 깨진다. 이 스택의 갱신은 사람만 한다. 반대로 버스 허용 목록 함수는 `central.yaml`이 아니라 이 스택에 둔다. 배포 역할이 함수 코드를 바꿀 수 없어야 하기 때문이다(3-2 `DenyBusAllowlistAnchor`).

> **주의** 경계 정책은 배포 역할이 고칠 수 없다(`DenyBoundaryPolicyChange`). 고칠 때는 관리자가 이 스택을 갱신하고 `plan`에서 IAM 변경을 확인한다.

## 6. 롤백 복구 절차 (사람)

배포 역할에는 `DeleteStack`과 비밀 강제 삭제가 없다. 첫 배포가 실패했을 때 사람이 SSO 세션에서 정리한다. 아래 명령은 **예시이며 에이전트는 실행하지 않는다.**

1. **`ROLLBACK_COMPLETE` 스택**은 다시 올릴 수 없다. 사람이 콘솔(CloudFormation → 스택 `alarmops-central` → 삭제)에서 지운다.
2. 스택이 지워져도 비밀 네 개(`alarmops/central/engine-database-url`, `alarmops/central/ingest-database-url`, `alarmops/central/monitor-database-url`, `alarmops/central/slack-bot-token`)는 기본 복구 기간(7~30일) 동안 삭제 예정 상태로 남아 같은 이름으로 다시 만들 수 없다. 사람이 즉시 삭제한다. 복구 기능(`restore-secret`)은 쓰지 않는다.

```bash
# 사람이 SSO 세션에서만. 실행 전에 비밀 이름과 리전을 다시 확인한다.
aws secretsmanager delete-secret --region ap-northeast-2 \
  --secret-id alarmops/central/engine-database-url --force-delete-without-recovery
aws secretsmanager delete-secret --region ap-northeast-2 \
  --secret-id alarmops/central/ingest-database-url --force-delete-without-recovery
aws secretsmanager delete-secret --region ap-northeast-2 \
  --secret-id alarmops/central/monitor-database-url --force-delete-without-recovery
aws secretsmanager delete-secret --region ap-northeast-2 \
  --secret-id alarmops/central/slack-bot-token --force-delete-without-recovery
# 확인: 삭제 중이면 DeletedDate가 나오고, 이미 사라졌으면 ResourceNotFoundException이 난다.
aws secretsmanager describe-secret --region ap-northeast-2 \
  --secret-id alarmops/central/engine-database-url --query DeletedDate
aws secretsmanager describe-secret --region ap-northeast-2 \
  --secret-id alarmops/central/ingest-database-url --query DeletedDate
aws secretsmanager describe-secret --region ap-northeast-2 \
  --secret-id alarmops/central/monitor-database-url --query DeletedDate
aws secretsmanager describe-secret --region ap-northeast-2 \
  --secret-id alarmops/central/slack-bot-token --query DeletedDate
```

3. SQS는 큐를 지운 뒤 **60초** 동안 같은 이름으로 다시 만들 수 없다. 스택을 지운 뒤 1분 이상 기다렸다가 `plan`을 다시 돌린다.
4. 스택이 `UPDATE_ROLLBACK_FAILED`이면 사람이 콘솔에서 스택 → 스택 작업 → **업데이트 롤백 계속**(Continue update rollback)을 한다. 막힌 리소스를 건너뛰는 선택은 원인을 본 뒤에만 한다.
5. 복구 뒤 `plan`부터 다시 한다. 승인자는 IAM 변경 표를 다시 읽는다.

## 7. 왜 이 권한이 필요한가

| 문장(Sid) | 워크플로 | 단계 | 이유 |
|---|---|---|---|
| `CfnBusStackRead` | deploy-central | `plan` / `Check the central bus stack exists` | 버스 스택이 있는지 확인 |
| `SamValidateListPolicies` | deploy-central | `plan` / `sam validate` | SAM 변환이 관리형 정책 목록을 읽는다(추정) |
| `CfnCentralStack`(`ListChangeSets`) | deploy-central | `plan` / `Remember the change sets that exist before`, `Change set to the job summary` | 변경 세트 목록 비교 |
| `SamBucketObjects`, `SamBucketList`, `CfnSamTransform`, `CfnCentralStack`(`CreateChangeSet`, `DescribeStackEvents`) | deploy-central | `plan` / `Create the change set (not executed)` (`sam deploy --s3-bucket "$SAM_ARTIFACT_BUCKET" --no-execute-changeset`) | 고정 버킷에 코드 zip 올리기, 변환 포함 변경 세트 만들기 |
| `CfnCentralStack`(`DescribeChangeSet`, `DescribeStacks`) | deploy-central | `plan` / `Change set to the job summary` | IAM 변경 표 출력 |
| `CfnCentralStack`(`GetTemplate`), `SamBucketObjects`(`GetObject`) | deploy-central | `apply` / `Verify the change set carries exactly the code…` | 처리된 템플릿에서 코드 위치를 읽고 zip을 내려받아 해시 대조 |
| `CfnCentralStack`(`ExecuteChangeSet`) | deploy-central | `apply` / `Execute the approved change set` | 승인된 변경 세트 실행(실행하는 쪽이 아래 리소스 권한을 쓴다) |
| `IamCreateRoleWithBoundary`, `IamRolePoliciesWithBoundary`, `IamChangeRoles`(신뢰 정책 변경은 상시·임시 권한 모두 없음, 4장), `IamAttachLambdaManagedPolicies`, `IamReadRoles` | deploy-central | `apply` / 실행 | `AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole`과 SAM 함수 역할 생성·변경 |
| `IamPassRoleToLambdaOnly` | deploy-central | `apply` / 실행 | 함수 생성 시 실행 역할 전달(Lambda 서비스로만) |
| `LambdaFunctions`, `LambdaEventSourceMappings*` 3개 | deploy-central | `apply` / 실행 | 함수 5개, SQS 이벤트 소스 2개, 규칙 호출 권한 |
| `Sqs` | deploy-central | `apply` / 실행 | 큐 6개와 큐 정책 |
| `EventsRulesOnCentralBus`, `EventsCentralBusRead` | deploy-central | `apply` / 실행 | 규칙 5개(중앙 버스 2, 기본 버스 `alarmops-sync-*` 3: 시간별·매일 동기화, 감시자 1분 `alarmops-sync-monitor-watcher`)와 대상·DLQ 설정 |
| `LogGroups`, `LogsDescribe` | deploy-central | `apply` / 실행 | 로그 그룹 5개 |
| `SecretsManagerSecretsNoValues` | deploy-central | `apply` / 실행 | 비밀 4개(DB 3개, Slack 봇 토큰 1개, 값 없이) |
| `CloudWatchAlarms`, `CloudWatchDescribe` | deploy-central | `apply` / 실행 | 알람 6개(DLQ 5개, 감시자 오류 1개) |
| `ApiGatewayHttpApi` | deploy-central | `apply` / 실행 | HTTP API와 `$default` 스테이지 |
| `CfnCentralStack`(`DescribeStacks`) | deploy-central | `apply` / `execute-change-set` 뒤 `wait`, `Stack outputs to the job summary` | 완료 대기와 출력 표 |
| `CfnBusStack`(`DescribeStacks`, 역할 `AlarmOpsDeployBus`) | bus-allowlist(환경 `central-bus`) | `Read the bus` / `migrate`의 옛 `AllowedAccountIds` 읽기 | `BusName` 출력과 옛 파라미터 값 읽기(스택은 고치지 않는다) |
| `EventsCentralBus`(`DescribeEventBus`, `PutPermission`/`RemovePermission`) (역할 `AlarmOpsDeployBus`) | bus-allowlist | `Write the bus policy`, `Verify the bus policy` | 비상 수동 경로: 문장 `acct-<12자리>` 하나를 읽고 고쳐 쓰고 확인 |
| (해당 없음: 배포 역할에 권한 없음) `AlarmOpsBusAllowlist` | 함수 `alarmops-bus-allowlist` | 연결 확인·해지(백엔드가 호출) | 3-3의 권한. 배포 역할은 이 함수 묶음을 바꾸지 못한다 |
| `Deny*` 9개 | deploy-central | 모든 단계 | 경계 우회, 비밀 값 접근 차단 |

## 8. 검증하지 못한 것

- 버스 허용 목록 함수(3-3): 실제 계정에서 돌려 보지 못했다. 버스 리소스 정책의 크기 한도(문장 약 25~30개 추정, 미실측)를 넘으면 함수가 `PUT_FAILED`를 낸다. 고객 20곳 전에 다시 본다. `ReservedConcurrentExecutions: 1`은 계정의 예약되지 않은 동시성이 10 이상 남아야 설정된다(신규 계정은 한도가 10일 수 있어 거부될 수 있다, 미실측). `DenyBusAllowlistAnchor`의 효과는 `plan`·IAM 시뮬레이터로 돌려 보지 못했고 템플릿 테스트의 글롭 대조로만 확인했다.

- 부트스트랩 스택 `central-bootstrap.yaml`은 `cfn-lint`와 `infra/test/test_central_bootstrap.py`(문서 JSON과 값을 푼 템플릿 정책의 비교)만 통과했다. 실제 스택 생성, `CAPABILITY_NAMED_IAM` 동작, 기존 공급자·버킷을 넘기는 경로, 스크립트의 `gh api` 호출은 돌려 보지 못했다(`sam`도 이 환경에 없다. 이 템플릿은 SAM 변환이 없는 순수 CloudFormation이다).
- 이 문서의 JSON은 문법만 검사했다(`python json.loads`). IAM 정책 시뮬레이터나 실제 `plan`으로는 돌려 보지 못했다.
- 동작 목록은 템플릿과 워크플로에서 도출했다. CloudFormation이 리소스 생성 때 부르는 보조 동작(예: 태그·조회)은 실제 `plan`/`apply`의 `AccessDenied` 메시지로 마무리한다. 처음 두세 번은 거부가 나올 수 있다고 보고 사람이 지켜본다.
- 확신이 낮은 항목: `sam validate`의 `iam:ListPolicies`, 변경 세트 ARN 리소스 형태(`changeSet/samcli-deploy*/*`), SAM이 붙이는 관리형 정책이 위 둘뿐인지, `lambda:FunctionArn` 조건이 `CreateEventSourceMapping`에서 CloudFormation 호출에도 채워지는지(안 채워지면 거부되니 첫 `apply`에서 본다), 고정 버킷에서 SAM이 `s3:PutObject` 외에 더 요구하는 동작.
- 경계 조건 키(`iam:PermissionsBoundary`)는 `CreateRole`, `PutRolePolicy`, `DeleteRolePolicy`, `AttachRolePolicy`, `DetachRolePolicy`, `PutRolePermissionsBoundary`에만 걸었다. 나머지 역할 변경 동작은 조건 키를 지원하지 않아 이름 범위로만 막는다.

## 부록. 템플릿을 쓸 수 없을 때 (손으로 만들기)

5절의 부트스트랩 스택을 쓸 수 없을 때만(예: CloudFormation을 못 쓰는 계정) 아래처럼 콘솔에서 만든다. 이 길은 템플릿과 따로 놀 수 있으니 JSON을 문서 1·2·3·3-1절에서 그대로 복사한다. 버스 허용 목록 함수(3-3)는 고객 연결 확인의 필수 부품이라 손으로 만들 때도 빠지면 안 된다. 역할 `AlarmOpsBusAllowlist`(3-3의 신뢰·권한 JSON)와 로그 그룹을 만들고 함수 코드는 `central-bootstrap.yaml`의 `Code.ZipFile`을 그대로 붙여 넣는다. 이 길에서는 `DenyBusAllowlistAnchor`를 3b 정책에 반드시 넣는다. 권한 경계 정책 → 역할(+권한 정책) 순서다. 경계가 먼저 있어야 권한 정책의 조건 ARN이 맞는다.

1. **권한 경계 정책 만들기**
   1. IAM → 정책 → 정책 생성
   2. 정책 편집기에서 **JSON** 탭을 고르고 위 2번 JSON을 붙여 넣는다. `<ACCOUNT_ID>`를 바꾼다.
   3. 다음 → 정책 이름 `AlarmOpsCentral-RoleBoundary` (정확히 이 이름) → 정책 생성
   4. 만든 정책을 열어 ARN을 확인한다. `arn:<PARTITION>:iam::<ACCOUNT_ID>:policy/AlarmOpsCentral-RoleBoundary`여야 한다.
2. **배포 역할 만들기**
   1. IAM → 역할 → 역할 생성
   2. 신뢰할 수 있는 엔터티 유형: **웹 자격 증명**
   3. 자격 증명 공급자: `token.actions.githubusercontent.com`, Audience: `sts.amazonaws.com`
   4. 마법사의 GitHub 조직 칸은 필수다. `hkjs96`을 넣는다. 리포지토리·브랜치 칸은 비워도 된다(`alarmops`를 넣어도 된다). 아래 3단계에서 신뢰 정책을 JSON으로 덮어쓰므로 `sub`는 거기서 정해진다.
   5. 권한 추가 화면은 정책을 고르지 않고 다음 → 역할 이름 `AlarmOpsDeployCentral` → 역할 생성
3. **신뢰 정책 덮어쓰기**
   1. 만든 역할 → 신뢰 관계 → 신뢰 정책 편집
   2. 위 1번 JSON을 붙여 넣고 `<ACCOUNT_ID>`를 바꾼다.
   3. 확인: `sub`가 `repo:<GITHUB_REPO_SUBJECT>:environment:central` 한 줄(자리표시자를 실제 값으로 바꾼 것)이고 `*`가 없다.
4. **권한 정책 넣기(관리형 정책 3개)**
   1. IAM → 정책 → 정책 생성 → **JSON** 탭
   2. 3a·3b·3c의 JSON을 각각 붙여 넣고 `<ACCOUNT_ID>`를 바꾼다.
   3. 정책 이름 `AlarmOpsDeployCentral-Cfn`, `AlarmOpsDeployCentral-Iam`, `AlarmOpsDeployCentral-Services` → 정책 생성
   4. 역할 → 권한 탭 → 권한 추가 → 정책 연결에서 세 정책을 모두 붙인다.
   5. 확인: `-Iam` 정책의 `iam:PermissionsBoundary` 값이 1번에서 만든 경계 정책 ARN과 글자까지 같다. 이름이 다르면 조건이 맞지 않아 `CreateRole`이 거부된다.
5. **최대 세션 시간**: 역할 → 요약 → 편집 → 최대 세션 기간 1시간.
6. **SAM 아티팩트 버킷 만들기**
   1. S3 → 버킷 만들기. 리전은 **서울(ap-northeast-2)**.
   2. 버킷 이름 예: `alarmops-central-artifacts-<ACCOUNT_ID>`
   3. 퍼블릭 액세스 모두 차단: 켬(기본값)
   4. 버킷 버전 관리: 활성화
   5. 기본 암호화: SSE-S3(Amazon S3 관리형 키)
   6. 버킷 만들기 후, 3a의 JSON의 `<SAM_ARTIFACT_BUCKET>` 두 곳을 이 버킷 이름으로 바꿔 4번의 `-Cfn` 정책을 갱신한다(새 버전).
   7. GitHub → Settings → Environments → `central` → Variables에 `SAM_ARTIFACT_BUCKET` = 버킷 이름을 추가한다.
7. **버스 허용 목록 역할 만들기**: 2번과 같은 방식으로 역할 `AlarmOpsDeployBus`를 만든다(웹 자격 증명, 같은 공급자·Audience, 조직 `hkjs96`).
   1. 신뢰 관계를 3-1의 신뢰 정책 JSON으로 덮어쓴다(`sub`는 `repo:<GITHUB_REPO_SUBJECT>:environment:central-bus`).
   2. IAM → 정책 → 정책 생성 → **JSON** → 3-1의 권한 JSON(`<ACCOUNT_ID>` 바꿈) → 이름 `AlarmOpsDeployBus`. 만든 정책을 이 역할에 붙인다.
   3. 최대 세션 기간 1시간. 경계 정책은 붙이지 않는다(이 역할은 역할을 만들지 못한다).
8. **GitHub 환경 `central-bus` 만들기**
   1. 저장소 → Settings → Environments → New environment → 이름 `central-bus`
   2. Deployment branches and tags → Selected branches and tags → `main`만 추가
   3. Required reviewers: 본인 한 명을 넣는다.
   4. Prevent self-review는 **끈다**(승인자가 1인이라 켜면 아무도 승인하지 못한다).
   5. Variables에 `CENTRAL_BUS_DEPLOY_ROLE_ARN` = `AlarmOpsDeployBus`의 ARN을 추가한다.
9. **배포 역할 ARN 변수**: `central` 환경 변수 `CENTRAL_DEPLOY_ROLE_ARN` = `AlarmOpsDeployCentral`의 ARN(GO-LIVE 4-2).
   - 두 역할의 ARN은 서로 다르다. `central` 환경에는 `CENTRAL_BUS_DEPLOY_ROLE_ARN`을 두지 않는다.
10. **경계 이름이 맞는지 확인**: 템플릿 PR("먼저 알아 둘 것" 1번)이 머지된 뒤 `plan`이 `CreateRole`을 통과하는지 본다. 거부되면 `plan` 로그의 거부 메시지에서 `iam:PermissionsBoundary` 조건과 템플릿의 경계 ARN을 대조한다.

> **주의** 경계 정책은 배포 역할이 고칠 수 없다(`DenyBoundaryPolicyChange`). 고칠 때는 관리자가 새 버전을 만들고 `plan`에서 IAM 변경을 확인한다.
> 이 부록으로 만든 역할·정책이 있으면 나중에 스택으로 옮길 때 5-3처럼 먼저 지워야 한다.
