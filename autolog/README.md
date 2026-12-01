# AutoLog

AWS CDK deployed stack that allows you to manipulate and ship AWS CloudWatch logs through tags.

## Installation

AutoLog lives in the `autolog/` directory of the truemark/public monorepo.

1. Install Node version 22+. The use of nvm is recommended. See https://github.com/nvm-sh/nvm
2. Clone the repository and install dependencies (pnpm 10+, see `packageManager` in the repository root `package.json`):
    ```bash
    git clone https://github.com/truemark/public.git
    cd public
    pnpm install
    ```
3. Set the AWS_REGION environment variable and credentials in your terminal or alternatively use AWS_PROFILE.
4. Build the project. This builds the shared `truemark-cdk-lib` library and both AutoLog packages:
    ```bash
    pnpm -r build
    ```
5. Run a diff
    ```bash
    cd autolog/cdk && cdk diff AutoLog
    ```
6. Deploy the stack
    ```bash
    cd autolog/cdk && cdk deploy AutoLog
    ```


## Supported Tags

### CloudWatch LogGroup Tags

| Tag               | Description                             |
|-------------------|-----------------------------------------|
| autolog:dest      | The destination logs will be written to |
| autolog:disabled      | If set to true, AutoLog will skip creating or delete existing logs subscription filter |

The following destination patterns are supported

| Destination                  | Description                                                                                                                                                      |
|------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| {{bucketName}}/{{indexName}} | Logs will be written to an s3 bucket managed by [overwatch](https://github.com/truemark/overwatch) using the path /autolog/{{indexName}}/{{account}}/{{region}}/ |

