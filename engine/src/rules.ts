/*
 * What the resource types mean for a flow chart. Types without a rule here follow the general ones in flow.ts, so every
 * type of every provider has a place on the chart.
 */

const list = (text: string) => new Set(text.trim().split(/\s+/));

/** Networks: drawn as frames around what runs in them. */
export const FRAMES: Record<string, 'network' | 'subnet' | 'namespace'> = Object.assign(Object.create(null), {
  aws_vpc: 'network', aws_default_vpc: 'network', aws_subnet: 'subnet', aws_default_subnet: 'subnet',
  azurerm_virtual_network: 'network', azurerm_subnet: 'subnet',
  google_compute_network: 'network', google_compute_subnetwork: 'subnet',
  oci_core_vcn: 'network', oci_core_subnet: 'subnet', alicloud_vpc: 'network', alicloud_vswitch: 'subnet',
  digitalocean_vpc: 'network', hcloud_network: 'network', hcloud_network_subnet: 'subnet', ibm_is_vpc: 'network', ibm_is_subnet: 'subnet',
  tencentcloud_vpc: 'network', tencentcloud_subnet: 'subnet', openstack_networking_network_v2: 'network', openstack_networking_subnet_v2: 'subnet',
  kubernetes_namespace: 'namespace', kubernetes_namespace_v1: 'namespace',
});

/** Settings of a frame. */
export const PLUMBING = /^(aws_(route$|route_table|main_route_table|default_|network_acl|vpc_(dhcp|ipv4|ipv6|security_group|block)|security_group|network_interface|flow_log|egress_only|nat_gateway|internet_gateway|ec2_(managed_prefix|subnet_cidr|tag)|vpc_endpoint_(route|subnet|security|policy))|azurerm_(route|network_security|subnet_)|google_compute_(route|firewall|router|global_address)|oci_core_(route|security|internet|dhcp)|digitalocean_firewall|hcloud_(firewall|network_route))/;

/** Shown at the edge of the frame. */
export const GATEWAYS: Record<string, string> = Object.assign(Object.create(null), {
  aws_internet_gateway: 'Internet gateway', aws_nat_gateway: 'NAT gateway', aws_egress_only_internet_gateway: 'Egress-only gateway', google_compute_router_nat: 'Cloud NAT', azurerm_nat_gateway: 'NAT gateway',
  oci_core_internet_gateway: 'Internet gateway', oci_core_nat_gateway: 'NAT gateway',
});

/** Always a box of its own, also when it refers to something of the same service. */
export const BOXES = list(`
  aws_lambda_function aws_sqs_queue aws_sns_topic aws_s3_bucket aws_s3_directory_bucket aws_dynamodb_table aws_instance aws_spot_instance_request
  aws_autoscaling_group aws_ecs_service aws_ecs_express_gateway_service aws_eks_cluster aws_vpc_endpoint aws_vpc_peering_connection
  aws_ec2_transit_gateway aws_vpn_gateway aws_customer_gateway aws_vpn_connection aws_lb aws_alb aws_elb aws_rds_cluster aws_db_instance aws_db_event_subscription
  aws_db_proxy aws_rds_global_cluster aws_sfn_state_machine aws_cloudfront_distribution aws_codebuild_project aws_codepipeline aws_codedeploy_app
  aws_codecommit_repository aws_glue_job aws_glue_crawler aws_glue_catalog_database aws_glue_workflow aws_kinesis_stream aws_kinesis_firehose_delivery_stream
  aws_kinesisanalyticsv2_application aws_cloudwatch_event_rule aws_cloudwatch_event_bus aws_apigatewayv2_api aws_api_gateway_rest_api aws_sagemaker_endpoint
  aws_sagemaker_notebook_instance aws_sagemaker_domain aws_sagemaker_pipeline aws_batch_job_queue aws_batch_job_definition aws_batch_compute_environment aws_cognito_user_pool
  aws_cognito_identity_pool aws_emr_cluster aws_msk_cluster aws_msk_serverless_cluster aws_mskconnect_connector aws_mq_broker aws_elasticache_cluster
  aws_elasticache_replication_group aws_elasticache_serverless_cache aws_memorydb_cluster aws_opensearch_domain aws_opensearchserverless_collection
  aws_redshift_cluster aws_redshiftserverless_workgroup aws_bedrockagent_agent aws_bedrockagent_knowledge_base aws_bedrockagent_flow aws_bedrockagentcore_agent_runtime
  aws_bedrockagentcore_gateway aws_route53_zone aws_efs_file_system aws_connect_instance aws_cloudwatch_metric_alarm aws_cloudwatch_composite_alarm aws_ecr_repository
  aws_secretsmanager_secret aws_ssm_parameter aws_transfer_server aws_dms_replication_task aws_dms_endpoint aws_datasync_task aws_appsync_graphql_api
  aws_appsync_api aws_iot_topic_rule aws_lexv2models_bot aws_wafv2_web_acl aws_scheduler_schedule aws_pipes_pipe aws_docdb_cluster aws_neptune_cluster
  aws_apprunner_service aws_amplify_app aws_elastic_beanstalk_environment aws_globalaccelerator_accelerator aws_lightsail_instance aws_grafana_workspace
  aws_athena_workgroup aws_athena_database aws_budgets_budget
  azurerm_storage_account azurerm_linux_web_app azurerm_windows_web_app azurerm_linux_function_app azurerm_windows_function_app azurerm_function_app_flex_consumption azurerm_app_service
  azurerm_kubernetes_cluster azurerm_mssql_server azurerm_mssql_database azurerm_postgresql_flexible_server azurerm_mysql_flexible_server azurerm_cosmosdb_account azurerm_key_vault azurerm_servicebus_namespace
  azurerm_eventhub_namespace azurerm_eventgrid_topic azurerm_eventgrid_event_subscription azurerm_container_app azurerm_container_registry azurerm_linux_virtual_machine azurerm_windows_virtual_machine
  azurerm_linux_virtual_machine_scale_set azurerm_lb azurerm_application_gateway azurerm_api_management azurerm_redis_cache azurerm_data_factory azurerm_logic_app_workflow azurerm_firewall azurerm_nat_gateway
  azurerm_log_analytics_workspace azurerm_application_insights azurerm_private_endpoint azurerm_virtual_network_gateway azurerm_bastion_host
  google_compute_instance google_compute_forwarding_rule google_compute_global_forwarding_rule google_compute_instance_group_manager google_compute_region_instance_group_manager
  google_container_cluster google_cloud_run_service google_cloud_run_v2_service google_cloud_run_v2_job google_cloudfunctions_function google_cloudfunctions2_function google_pubsub_topic google_pubsub_subscription
  google_storage_bucket google_sql_database_instance google_bigquery_dataset google_bigquery_table google_redis_instance google_spanner_instance google_firestore_database google_secret_manager_secret
  google_cloud_scheduler_job google_cloud_tasks_queue google_eventarc_trigger google_dataflow_job google_dns_managed_zone google_artifact_registry_repository google_compute_router_nat google_workflows_workflow
  kubernetes_deployment kubernetes_deployment_v1 kubernetes_stateful_set kubernetes_stateful_set_v1 kubernetes_daemonset kubernetes_daemon_set_v1 kubernetes_job kubernetes_job_v1 kubernetes_cron_job kubernetes_cron_job_v1
  kubernetes_service kubernetes_service_v1 kubernetes_ingress kubernetes_ingress_v1 kubernetes_config_map kubernetes_config_map_v1 kubernetes_secret kubernetes_secret_v1 kubernetes_persistent_volume_claim kubernetes_persistent_volume_claim_v1 kubernetes_pod kubernetes_pod_v1
  helm_release
`);

/** Belongs to whatever uses it: a role to its function, a certificate to its load balancer. */
export const HELPER = new RegExp(
  `^(${[
    'aws_iam_(role|instance_profile|policy|openid_connect_provider|saml_provider|server_certificate)',
    'aws_kms_(key|alias|replica_key|external_key)',
    'aws_cloudwatch_log_(group|stream)',
    'aws_acm_certificate',
    'aws_key_pair',
    'aws_launch_(template|configuration)',
    'aws_ecs_(task_definition|cluster|capacity_provider)',
    'aws_security_group',
    'aws_default_security_group',
    'aws_(lb|alb)_target_group',
    'aws_(eip|network_interface|placement_group|ami|ami_copy|ebs_snapshot)',
    'aws_\\w+_(subnet_group|parameter_group|option_group)',
    'aws_(redshift|memorydb|dax)_(subnet_group|parameter_group)',
    'aws_cloudfront_(origin_access_control|origin_access_identity|cache_policy|origin_request_policy|response_headers_policy|function|key_group|public_key|key_value_store|vpc_origin|field_level\\w*|continuous\\w*)',
    'aws_lambda_(layer_version|code_signing_config)',
    'aws_(api_gateway|apigatewayv2)_vpc_link',
    'aws_service_discovery_\\w+',
    'aws_sagemaker_(model|endpoint_configuration|image|image_version)',
    'aws_glue_(connection|security_configuration|classifier|registry)',
    'aws_batch_scheduling_policy',
    'aws_wafv2_(ip_set|regex_pattern_set|rule_group)',
    'aws_elasticache_(user|user_group)',
    'aws_msk_configuration|aws_mq_configuration|aws_mskconnect_(custom_plugin|worker_configuration)',
    'aws_codestarconnections_\\w+|aws_codeconnections_\\w+',
    'aws_bedrock_guardrail',
    'aws_scheduler_schedule_group',
    'aws_s3_access_point',
    'aws_eks_access_entry',
    'azurerm_(resource_group|service_plan|app_service_plan|network_interface|public_ip\\w*|network_security_group|user_assigned_identity|availability_set|container_app_environment|proximity_placement_group|ssh_public_key|private_dns_zone)',
    'azuread_(application\\w*|service_principal\\w*)',
    'google_(service_account\\w*|project|project_service|kms_\\w+|folder)',
    'google_compute_(address|global_address|health_check|region_health_check|http_health_check|https_health_check|instance_template|region_instance_template|backend_service|region_backend_service|backend_bucket|url_map|region_url_map|target_\\w+|ssl_certificate|managed_ssl_certificate|ssl_policy|region_network_endpoint_group|network_endpoint_group|instance_group|security_policy|autoscaler)',
    'google_vpc_access_connector',
    'kubernetes_(service_account\\w*|storage_class\\w*|persistent_volume(_v1)?|role\\w*|cluster_role\\w*)',
    'digitalocean_(ssh_key|project|tag)|hcloud_(ssh_key|placement_group|primary_ip)',
  ].join('|')})$`,
);

/** Belongs to what it refers to, whatever service that is. */
export const CHILD =
  /(^aws_iam_(role|user|group)_policy|^aws_appautoscaling_|^aws_autoscaling_|^aws_rolesanywhere_|_(attachment|association|policy|policies|permission|permissions|rule|membership|member|binding|grant|validation|version|alias|record|subscription|acl|tag|tags|configuration|setting|settings|key|secret|user|role|role_assignment|access|assignment|attribute|cname|lifecycle\w*|notification|schedule|route|listener|target|integration|deployment|stage|hook|webhook|credential|credentials|data)(_v\d)?$)/;

/** Data sources that only look something up. */
export const LOOKUP =
  /^(aws_(caller_identity|region|regions|partition|availability_zones?|canonical_user_id|ami|ami_ids|ip_ranges|iam_policy_document|iam_policy|iam_role|iam_session_context|elb_service_account|cloudtrail_service_account|redshift_service_account|cloudfront_\w+|ec2_managed_prefix_list|prefix_list|service|service_principal|default_tags|arn|ec2_instance_type\w*|rds_\w+|eks_addon_version|eks_cluster_auth|ecr_authorization_token|organizations_\w+|kms_\w+|acm_certificate|ssm_parameters_by_path|servicequotas_\w+|security_groups?|route_tables?|billing_service_account|lambda_layer_version|ecs_task_definition)|azurerm_(client_config|subscription|resource_group|role_definition|builtin_role_definition)|azuread_\w+|google_(project|projects|client_config|client_openid_userinfo|compute_(zones|regions|image)|iam_policy|service_account\w*|netblock_ip_ranges)|kubernetes_\w+|cloudinit_\w+)$/;

/** People outside reach these first. */
export const ENTRANCES = list(`
  aws_cloudfront_distribution aws_apigatewayv2_api aws_api_gateway_rest_api aws_lb aws_alb aws_elb aws_apprunner_service aws_amplify_app aws_appsync_graphql_api aws_appsync_api
  aws_globalaccelerator_accelerator aws_connect_instance aws_elastic_beanstalk_environment aws_lightsail_instance aws_transfer_server aws_ecs_express_gateway_service aws_route53_zone
  azurerm_linux_web_app azurerm_windows_web_app azurerm_app_service azurerm_static_web_app azurerm_application_gateway azurerm_api_management azurerm_cdn_frontdoor_profile azurerm_container_app azurerm_dns_zone
  google_cloud_run_service google_cloud_run_v2_service google_compute_forwarding_rule google_compute_global_forwarding_rule google_api_gateway_gateway google_dns_managed_zone google_app_engine_application
  kubernetes_ingress kubernetes_ingress_v1 cloudflare_zone cloudflare_pages_project vercel_project netlify_site digitalocean_app digitalocean_loadbalancer hcloud_load_balancer heroku_app
`);
/** A name service in front of another entrance. */
export const NAMES = /^(aws_route53_zone|azurerm_dns_zone|google_dns_managed_zone|cloudflare_zone)$/;

/** Services that look after the others. */
export const SUPPORT = /^(Budgets|CloudWatch.*|CloudTrail|Config|CodeDeploy|CodeBuild|CodePipeline|CodeCommit|Backup|X-Ray|IAM|KMS|GuardDuty|Security Hub|Inspector|Trusted Advisor|Health|Cost .*|Resource Groups|Service Quotas|Systems Manager|Chatbot|Amazon Q Developer.*|Synthetics|Managed Grafana|Managed Service for Prometheus)$/;
/** ... and the words on the arrows of others that do. */
export const CHANGES = /^(changes|deploys (to|with))$/;

/** Attributes that say nothing about the flow. */
export const QUIET = /^(depends_on|lifecycle|provider|providers|tags|tags_all|labels|annotations|triggers|triggers_replace|replace_triggered_by|timeouts|provisioner|connection|availability_zones?|region|location|project|resource_group_name|source_code_hash|etag|redeployment|count|for_each)$/;
/** Attributes that hold a policy: read by policy.ts. */
export const POLICY = /^(policy|assume_role_policy|inline_policy|access_policy|access_policies|policy_document|policy_text|repository_policy|resource_policy|file_system_policy|container_policy|managed_policy_arns)$/;

/** Attributes that name where something comes from: the flow runs the other way. */
export const FROM = /^(source|source_\w*|\w*_source|\w*_source_\w*|\w+_source_arn|event_source\w*|input|input_\w*|inputs?|upstream\w*|from_\w+|dimensions|metric_query|watched\w*|replicate_source_db|replication_source\w*|consumer_\w+|scope_from|trigger|topic_id)$/;
/** ... except here, where the source is fetched on purpose, like a web page behind CloudFront. */
export const FETCHES = /^(aws_cloudfront_distribution|aws_lambda_function|aws_codepipeline|aws_amplify_app|aws_apprunner_service|aws_scheduler_schedule|aws_cloudwatch_event_target|module|google_pubsub_subscription|helm_release)$/;

/** Words on an arrow, by the type and attribute that make it. The first match counts. */
export const VERBS: [RegExp, RegExp, string][] = [
  [/_event_source_mapping$/, /source/, 'triggers'],
  [/^aws_lambda_permission$/, /source_arn/, 'invokes'],
  [/_event_target$|^aws_scheduler_|_eventarc_/, /./, 'triggers'],
  [/^aws_pipes_pipe$/, /source/, 'feeds'],
  [/^aws_pipes_pipe$/, /target/, 'sends to'],
  [/^aws_sns_topic_subscription$|_notification$|_event_subscription$|^google_pubsub_subscription$/, /endpoint|arn|url|push/, 'notifies'],
  [/^aws_cloudfront_distribution$/, /origin/, 'gets content from'],
  [/^aws_cloudfront_distribution$/, /web_acl/, 'is protected by'],
  [/^aws_route53_record$|_dns_record$|_record_set$/, /./, 'points to'],
  [/_alarm$/, /action/, 'alerts'],
  [/_alarm$/, /dimensions|metric/, 'is watched by'],
  [/^aws_budgets_/, /./, 'alerts'],
  [/^aws_codedeploy_/, /alarm/, 'checks'],
  [/_(integration|route)$/, /uri|target|backend/, 'calls'],
  [/_authorizer$/, /./, 'checks sign-in with'],
  [/^aws_wafv2_web_acl_association$/, /./, 'protects'],
  [/dead_letter|redrive/, /./, 'failed messages'],
  [/^aws_codepipeline$/, /./, 'runs'],
  [/^aws_codebuild_project$/, /^source|secondary_source/, 'gives code to'],
  [/^aws_kinesis_firehose_/, /source/, 'feeds'],
  [/^aws_kinesis_firehose_/, /destination|bucket|configuration/, 'delivers to'],
  [/^aws_cloudwatch_log_subscription_filter$/, /destination/, 'sends logs to'],
  [/^kubernetes_ingress/, /./, 'sends traffic to'],
];

/** Services that every project touches a little. They would only be noise as boxes of their own. */
export const NOISE = list('* logs cloudwatch xray kms sts iam ec2 ec2messages ssmmessages tag resource-groups application-autoscaling autoscaling elasticloadbalancing ecr-public servicequotas account pricing ce health support organizations ds notifications acm');

/** "FunctionName" and the like, with a plain name as the value. */
export const NAMED: Record<string, string> = Object.assign(Object.create(null), {
  functionname: 'lambda', queuename: 'sqs', topicname: 'sns', topicarn: 'sns', tablename: 'dynamodb', bucketname: 's3', bucket: 's3', streamname: 'kinesis', deliverystreamname: 'firehose',
  statemachinearn: 'states', dbinstanceidentifier: 'rds', dbclusteridentifier: 'rds', clustername: 'ecs', servicename: 'ecs', loadbalancer: 'elasticloadbalancing', apiname: 'apigateway', apiid: 'apigatewayv2',
  instanceid: 'ec2', autoscalinggroupname: 'autoscaling', rulename: 'events', projectname: 'codebuild', cacheclusterid: 'elasticache', distributionid: 'cloudfront', repositoryname: 'ecr', userpool: 'cognitoidp',
});

/** Attributes that hold a readable name, the best one first. */
export const NAME_ATTRIBUTES = ['name', 'function_name', 'bucket', 'cluster_identifier', 'identifier', 'replication_group_id', 'cluster_id', 'domain', 'domain_name', 'alias', 'instance_alias', 'title', 'display_name', 'repository_name', 'name_prefix', 'bucket_prefix'];
/** Terraform names that say nothing. */
export const PLAIN_NAMES = /^(this|main|default|self|example|a|x|it|resource|app|primary)$/;
